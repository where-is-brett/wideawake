// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { madeUpKey } from '../../format/test-p256.ts';
import { exampleDisplay } from '../../format/example-display.ts';
import { base64urlEncode } from '../public/app/contract.js';
import { REG_PREPARED_MAX_MS } from '../public/app/register.js';
import { h } from '../public/app/h.js';
import { load } from '../public/app/router.js';
import { slot } from '../public/app/slots/register.js';
import {
  REG_BUTTON, REG_COMPARE, REG_DONE, REG_LINE, REG_NOT_READY, REG_REFUSED, REG_SIGNED_OUT, REG_TITLE, REG_UNREACHABLE,
  resetRegisterState, useRegisterDeps,
} from '../public/app/view-register.js';
import { click, fakeCredentials } from './fake-authenticator.ts';
import { setVisibility } from './fake-answering.ts';

const HOST = 'dash.example.test';
const FP = 'abcdefghijklmnopqrst';
const T0 = new Date('2026-12-02T22:00:00Z');
type Answer = { status: number; body: unknown; ended: boolean } | null;
type Sent = { path: string; body: any };

const st = (over: Record<string, unknown> = {}) => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display: exampleDisplay,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [],
  previousVisit: null,
  chats: {},
  registration: true,
  rpId: HOST,
  ...over,
});
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const stateFetch = (state: unknown) => async (url: string) => ok(url === '/api/state' ? state : {});
const app = () => document.getElementById('app')!;
const bytes = (n: number, v = 7) => new Uint8Array(n).fill(v);
const challengeAnswer = (v = 7): Answer => ({
  status: 201,
  ended: false,
  body: { challenge: base64urlEncode(bytes(32, v)), rpId: HOST, userId: base64urlEncode(bytes(16, 9)) },
});
const created = (over: Partial<Answer & object> = {}): Answer => ({ status: 201, ended: false, body: { fingerprint: FP }, ...over });

/** A recording post: the challenge answers (one per ask) and the answer to the registration. */
function recorder(register: Answer | (() => Answer) = created(), challenge: Answer | (() => Answer) | null = null, gate: Promise<void> | null = null) {
  const sent: Sent[] = [];
  let n = 0;
  const fresh = () => challengeAnswer(++n);
  const post = async (path: string, body: object) => {
    sent.push({ path, body });
    if (gate && path === '/api/register/challenge') await gate;
    const a = path === '/api/register/challenge' ? (challenge ?? fresh) : register;
    return typeof a === 'function' ? a() : a;
  };
  const asks = () => sent.filter((s) => s.path === '/api/register/challenge').length;
  const writes = () => sent.filter((s) => s.path === '/api/register').length;
  return { post, sent, asks, writes };
}

const settle = async (rounds = 40) => {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r));
};
/**
 * Waits, a tick at a time, until the page shows what the test then asserts, and drains what follows. The fake
 * authenticator's create hashes with crypto.subtle, which Node runs on its thread pool: under load that takes
 * longer than any fixed count of ticks. Real time (performance is not faked) bounds the wait, inside the test timeout.
 */
const until = async (shown: () => boolean, ms = 4000) => {
  const start = performance.now();
  while (!shown()) {
    if (performance.now() - start > ms) throw new Error(`the page did not reach the awaited state in ${ms} ms`);
    await new Promise<void>((r) => setImmediate(r));
  }
  await settle();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
};

async function key() {
  return fakeCredentials({ hostname: HOST, origin: 'https://' + HOST, key: await madeUpKey() });
}

async function boot(rec: ReturnType<typeof recorder>, opts: { hash?: string; state?: Record<string, unknown>; credentials?: unknown } = {}) {
  const credentials = opts.credentials ?? (await key());
  useRegisterDeps({ post: rec.post, credentials });
  location.hash = opts.hash ?? '#/register';
  const state = st(opts.state);
  const loaded = await load(stateFetch(state));
  await settle();
  return { credentials: credentials as ReturnType<typeof fakeCredentials>, state, loaded };
}
const must = <T>(v: T | null): T => {
  expect(v).not.toBeNull();
  return v as T;
};
/** Credentials that record the challenge each create was given. */
function spying(inner: ReturnType<typeof fakeCredentials>) {
  const seen: number[] = [];
  return {
    calls: inner.calls,
    seen,
    create: (o: any) => {
      seen.push(o.publicKey.challenge[0]);
      return inner.create(o);
    },
  };
}
const button = () => must(app().querySelector<HTMLButtonElement>('button.button'));
const lineEl = () => must(app().querySelector<HTMLElement>('p[role="status"]'));
const tap = () => click(button(), () => {});
const statusText = () => app().querySelector('p[role="status"]')?.textContent ?? null;
const enabled = () => app().querySelector<HTMLButtonElement>('button.button')?.disabled === false;
const shows = (t: string) => (app().textContent ?? '').includes(t);

// load() adds window and document listeners it never removes; take them off after each test so a finished page cannot draw into the next.
const added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
function track(target: EventTarget) {
  const real = target.addEventListener.bind(target);
  vi.spyOn(target, 'addEventListener').mockImplementation((type: string, fn: any, opts?: any) => {
    added.push([target, type, fn]);
    real(type, fn, opts);
  });
}

beforeEach(() => {
  track(window);
  track(document);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(T0);
  resetRegisterState();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});
afterEach(() => {
  resetRegisterState();
  for (const [target, type, fn] of added.splice(0)) target.removeEventListener(type, fn);
  vi.restoreAllMocks();
  setVisibility('visible');
  vi.useRealTimers();
});

describe('the register page slot', () => {
  it('registers exactly the register screen', () => {
    expect(Object.keys(slot)).toEqual(['screens']);
    expect(Object.keys(slot.screens!)).toEqual(['register']);
    expect(typeof slot.screens!.register).toBe('function');
    expect(slot.screens!.register.length).toBe(3);
    expect(readFileSync(process.cwd() + '/site/public/app/slots/register.css', 'utf8')).toBe('');
  });
});

describe('off', () => {
  const cases: [string, Record<string, unknown>][] = [
    ['registration missing', { registration: undefined }],
    ['registration false', { registration: false }],
    ["registration 'true'", { registration: 'true' }],
    ['not the owner', { me: { label: 'Me', owner: false } }],
    ['rpId null', { rpId: null }],
    ["owner 'true'", { me: { label: 'Me', owner: 'true' } }],
    ['owner 1', { me: { label: 'Me', owner: 1 } }],
    ['me missing', { me: undefined }],
    ['rpId 1', { rpId: 1 }],
    ['rpId an object', { rpId: {} }],
  ];
  it.each(cases)('#/register draws "Nothing here." and asks nothing: %s', async (_name, over) => {
    const rec = recorder();
    const { credentials } = await boot(rec, { state: over });
    expect(app().textContent).toBe('HomeNothing here.');
    expect(app().children.length).toBe(1);
    expect(app().firstElementChild!.tagName).toBe('SECTION');
    expect(app().firstElementChild!.getAttribute('data-screen')).toBe('nothing');
    await advance(REG_PREPARED_MAX_MS + 1);
    expect(rec.sent).toEqual([]);
    expect(credentials.calls).toEqual([]);
  });
  it('#/register/x draws "Nothing here." with registration on', async () => {
    const rec = recorder();
    await boot(rec, { hash: '#/register/x' });
    expect(app().textContent).toBe('HomeNothing here.');
    expect(app().firstElementChild!.getAttribute('data-screen')).toBe('nothing');
    expect(rec.sent).toEqual([]);
  });
});

describe('on', () => {
  it('asks one challenge and enables Register when it comes', async () => {
    let open: () => void = () => {};
    const rec = recorder(created(), challengeAnswer(), new Promise<void>((r) => (open = r)));
    useRegisterDeps({ post: rec.post, credentials: await key() });
    location.hash = '#/register';
    await load(stateFetch(st()));
    const section = app().firstElementChild!;
    expect(section.tagName).toBe('SECTION');
    expect(section.getAttribute('class')).toBe('card');
    expect(section.getAttribute('data-screen')).toBe('register');
    expect([...section.children].map((c) => c.tagName)).toEqual(['A', 'H2', 'P', 'BUTTON', 'P']);
    expect(section.children[1].textContent).toBe(REG_TITLE);
    expect(section.children[2].textContent).toBe(REG_LINE);
    expect(section.children[3].textContent).toBe(REG_BUTTON);
    expect(section.children[3].getAttribute('class')).toBe('button');
    expect(section.children[4].getAttribute('role')).toBe('status');
    expect(section.children[4].textContent).toBe('');
    expect(button().disabled).toBe(true);
    await settle();
    expect(rec.asks()).toBe(1);
    expect(button().disabled).toBe(true);
    open();
    await settle();
    expect(button().disabled).toBe(false);
    window.dispatchEvent(new Event('hashchange'));
    await settle();
    expect(rec.asks()).toBe(1);
    expect(button().disabled).toBe(false);
  });

  it('a tap registers and shows the fingerprint with Copy', async () => {
    const rec = recorder();
    const { credentials } = await boot(rec);
    tap();
    expect(credentials.calls).toEqual([{ method: 'create', sync: true }]);
    await until(() => rec.writes() === 1 && shows(FP));
    expect(rec.writes()).toBe(1);
    const w = rec.sent.find((s) => s.path === '/api/register')!;
    expect(Object.keys(w.body).sort()).toEqual(['attestationObject', 'clientDataJSON', 'spki']);
    expect(typeof w.body.spki).toBe('string');
    const section = app().firstElementChild!;
    expect(section.getAttribute('data-screen')).toBe('register');
    expect(section.textContent).toContain(REG_DONE);
    expect(section.textContent).toContain(FP);
    expect(section.textContent).toContain(REG_COMPARE);
    const fp = [...section.querySelectorAll('p')].find((p) => p.textContent === FP);
    expect(fp).toBeTruthy();
    expect(section.querySelector('button.copy-draft')!.textContent).toBe('Copy');
    expect([...section.querySelectorAll('button')].some((b) => b.textContent === REG_BUTTON)).toBe(false);
    window.dispatchEvent(new Event('hashchange'));
    await settle();
    expect(app().textContent).toContain(FP);
    expect([...app().querySelectorAll('button')].some((b) => b.textContent === REG_BUTTON)).toBe(false);
    await advance(REG_PREPARED_MAX_MS + 1);
    expect(rec.asks()).toBe(1);
    expect(app().textContent).toContain(FP);
  });

  it('Copy writes the fingerprint', async () => {
    const rec = recorder();
    await boot(rec);
    tap();
    await until(() => app().querySelector('button.copy-draft') !== null);
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => void written.push(t) }, configurable: true });
    app().querySelector<HTMLButtonElement>('button.copy-draft')!.click();
    await settle();
    expect(written).toEqual([FP]);
  });

  it('a double tap prompts once', async () => {
    const rec = recorder();
    const { credentials } = await boot(rec);
    const b = button();
    click(b, () => {});
    click(b, () => {});
    click(b, () => {});
    await until(() => rec.writes() === 1 && shows(FP));
    expect(credentials.calls.filter((c) => c.method === 'create')).toHaveLength(1);
    expect(rec.writes()).toBe(1);
  });

  it('a redraw while the tap is in flight asks no challenge', async () => {
    let open: () => void = () => {};
    const rec = recorder(() => created(), challengeAnswer());
    const slow = new Promise<void>((r) => (open = r));
    const inner = rec.post;
    const { credentials } = await boot(rec);
    useRegisterDeps({ post: async (path: string, body: object) => (path === '/api/register' ? (await slow, inner(path, body)) : inner(path, body)), credentials });
    tap();
    await settle();
    window.dispatchEvent(new Event('hashchange'));
    await settle();
    expect(rec.asks()).toBe(1);
    open();
    await until(() => shows(FP));
    expect(app().textContent).toContain(FP);
    expect(rec.asks()).toBe(1);
  });

  it('an aged challenge is not used: a fresh one is asked and nothing is prompted', async () => {
    const rec = recorder();
    const { credentials } = await boot(rec);
    expect(rec.asks()).toBe(1);
    vi.setSystemTime(new Date(T0.getTime() + REG_PREPARED_MAX_MS));
    tap();
    await settle();
    expect(credentials.calls).toEqual([]);
    expect(rec.asks()).toBe(2);
    expect(button().disabled).toBe(false);
    tap();
    await settle();
    expect(credentials.calls).toHaveLength(1);
  });

  it('the renewal timer asks again on a shown page', async () => {
    const rec = recorder();
    await boot(rec);
    await advance(REG_PREPARED_MAX_MS + 1);
    expect(rec.asks()).toBe(2);
    expect(button().disabled).toBe(false);
  });

  it('the renewal timer only drops on a hidden page, and the page asks when it shows', async () => {
    const rec = recorder();
    await boot(rec);
    setVisibility('hidden');
    await settle();
    await advance(REG_PREPARED_MAX_MS + 1);
    expect(rec.asks()).toBe(1);
    expect(button().disabled).toBe(true);
    setVisibility('visible');
    await settle();
    expect(rec.asks()).toBe(2);
    expect(button().disabled).toBe(false);
  });

  it('does not ask again on showing the page while a challenge is held', async () => {
    const rec = recorder();
    await boot(rec);
    setVisibility('hidden');
    setVisibility('visible');
    await settle();
    expect(rec.asks()).toBe(1);
  });

  it('a challenge is not asked by the timer once the screen has left the document', async () => {
    const rec = recorder();
    await boot(rec);
    location.hash = '#/';
    window.dispatchEvent(new Event('hashchange'));
    await settle();
    expect(app().querySelector('[data-screen="register"]')).toBeNull();
    await advance(REG_PREPARED_MAX_MS + 1);
    expect(rec.asks()).toBe(1);
    location.hash = '#/register';
    window.dispatchEvent(new Event('hashchange'));
    await settle();
    expect(rec.asks()).toBe(2);
    expect(button().disabled).toBe(false);
  });

  it('a tab shown after the screen was left asks nothing', async () => {
    const rec = recorder();
    await boot(rec);
    location.hash = '#/';
    window.dispatchEvent(new Event('hashchange'));
    await advance(REG_PREPARED_MAX_MS + 1);
    setVisibility('hidden');
    setVisibility('visible');
    await settle();
    expect(rec.asks()).toBe(1);
  });

  it('a tab shown while registration is off asks nothing and does not latch not-ready', async () => {
    const rec = recorder();
    const { state, loaded } = await boot(rec);
    state.registration = false;
    await loaded.refresh();
    await settle();
    expect(app().textContent).toBe('HomeNothing here.');
    await advance(REG_PREPARED_MAX_MS + 1);
    setVisibility('hidden');
    setVisibility('visible');
    await settle();
    expect(rec.asks()).toBe(1);
    state.registration = true;
    await loaded.refresh();
    await settle();
    expect(lineEl().textContent).toBe('');
    expect(rec.asks()).toBe(2);
    expect(button().disabled).toBe(false);
  });

  it('an aged challenge is dropped, and a fresh one asked, when the tab is shown', async () => {
    const rec = recorder();
    await boot(rec);
    vi.setSystemTime(new Date(T0.getTime() + REG_PREPARED_MAX_MS));
    setVisibility('hidden');
    setVisibility('visible');
    expect(button().disabled).toBe(true);
    await settle();
    expect(rec.asks()).toBe(2);
    expect(button().disabled).toBe(false);
  });

  it('keeps the done view across redraws: the Copied line survives', async () => {
    const rec = recorder();
    await boot(rec);
    tap();
    await until(() => app().querySelector('button.copy-draft') !== null);
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => void written.push(t) }, configurable: true });
    const fp = [...app().querySelectorAll('p')].find((p) => p.textContent === FP)!;
    must(app().querySelector<HTMLButtonElement>('button.copy-draft')).click();
    await settle();
    expect(app().querySelector('.copy-status')!.textContent).toBe('Copied.');
    window.dispatchEvent(new Event('hashchange'));
    await settle();
    expect(app().querySelector('.copy-status')!.textContent).toBe('Copied.');
    expect([...app().querySelectorAll('p')].find((p) => p.textContent === FP)).toBe(fp);
  });

  it('uses the fresh challenge after a failure, never the spent one', async () => {
    const rec = recorder({ status: 403, ended: false, body: null });
    const inner = await key();
    const credentials = spying(inner);
    await boot(rec, { credentials });
    for (const k of [1, 2, 3]) {
      tap();
      await until(() => rec.writes() === k && statusText() === REG_REFUSED && enabled());
    }
    expect(credentials.seen).toEqual([1, 2, 3]);
  });

  it('a create that fails otherwise draws REG_REFUSED and Register comes back with a fresh challenge', async () => {
    const rec = recorder();
    const credentials = {
      calls: [] as string[],
      create: async () => {
        throw new Error('boom');
      },
    };
    await boot(rec, { credentials });
    tap();
    await settle();
    expect(lineEl().textContent).toBe(REG_REFUSED);
    expect(rec.writes()).toBe(0);
    expect(rec.asks()).toBe(2);
    expect(button().disabled).toBe(false);
  });

  const failures: [string, Answer | (() => Answer), string | null][] = [
    ['a 403', { status: 403, ended: false, body: null }, REG_REFUSED],
    ['no answer', null, REG_UNREACHABLE],
    ['a 409', { status: 409, ended: false, body: null }, REG_REFUSED],
    ['a 422', { status: 422, ended: false, body: { error: 'guard' } }, REG_REFUSED],
    ['a sign-in that ended', { status: 403, ended: true, body: null }, REG_SIGNED_OUT],
  ];
  it.each(failures)('%s draws its line and Register comes back with a fresh challenge', async (_n, answer, line) => {
    const rec = recorder(answer);
    await boot(rec);
    tap();
    await until(() => statusText() === line && rec.asks() === 2 && enabled());
    expect(lineEl().textContent).toBe(line);
    expect(rec.asks()).toBe(2);
    expect(button().disabled).toBe(false);
    expect(app().textContent).not.toContain(REG_DONE);
  });

  it('a dismissed prompt draws no line and Register comes back with a fresh challenge', async () => {
    const rec = recorder();
    const credentials = {
      calls: [] as string[],
      create: async () => {
        throw new DOMException('no', 'NotAllowedError');
      },
    };
    await boot(rec, { credentials });
    tap();
    await settle();
    expect(lineEl().textContent).toBe('');
    expect(rec.writes()).toBe(0);
    expect(rec.asks()).toBe(2);
    expect(button().disabled).toBe(false);
  });

  it('a prepare refusal draws REG_NOT_READY and Register stays disabled', async () => {
    const rec = recorder(created(), { status: 403, ended: false, body: null });
    await boot(rec);
    expect(lineEl().textContent).toBe(REG_NOT_READY);
    expect(button().disabled).toBe(true);
    window.dispatchEvent(new Event('hashchange'));
    setVisibility('hidden');
    setVisibility('visible');
    await advance(REG_PREPARED_MAX_MS + 1);
    expect(rec.asks()).toBe(1);
    expect(lineEl().textContent).toBe(REG_NOT_READY);
    expect(button().disabled).toBe(true);
  });

  it('shows text as text', async () => {
    const rec = recorder(created({ body: { fingerprint: '<img src=x>' } }));
    await boot(rec);
    tap();
    await until(() => statusText() === REG_REFUSED && rec.asks() === 2 && enabled());
    expect(lineEl().textContent).toBe(REG_REFUSED);
    expect(app().textContent).not.toContain('<img');
    expect(app().querySelector('img')).toBeNull();
    expect(app().children.length).toBe(1);
    expect(app().firstElementChild!.getAttribute('data-screen')).toBe('register');
  });

  it('leaves no timer behind once reset', async () => {
    const rec = recorder();
    await boot(rec);
    // The router's own interval is faked too; only the module's timer must go.
    const before = vi.getTimerCount();
    resetRegisterState();
    expect(vi.getTimerCount()).toBe(before - 1);
  });
});
