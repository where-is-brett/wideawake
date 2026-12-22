// @vitest-environment happy-dom
// The page's pulse loop (a held fetch of /api/pulse, through the page's one fetch helper) and the Mac line on home.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplay } from '../../format/example-display.ts';
import { LOCK_HEADER } from '../public/app/contract.js';
import { pageFetch } from '../public/app/page-fetch.js';
import { h } from '../public/app/h.js';
import { resetChatState } from '../public/app/view-chat.js';
import { closeMenu } from '../public/app/menu.js';
import { load, startPulse } from '../public/app/router.js';
import { renderHome } from '../public/app/view-home.js';


// The visit's key is made-up here: its signing returns one fixed header value and notes what it was asked to sign.
const { SIGNED, signed } = vi.hoisted(() => ({ SIGNED: '00000000000000000000000001.1.' + 'A'.repeat(86), signed: [] as string[] }));
vi.mock('../public/app/visit-key.js', async (original) => {
  const real = await original<typeof import('../public/app/visit-key.js')>();
  return {
    ...real,
    VisitKey: {
      ...real.VisitKey,
      signRequest: async (method: string, pathAndQuery: string) => {
        signed.push(`${method} ${pathAndQuery}`);
        return SIGNED;
      },
    },
  };
});

const st = {
  me: { label: 'Me', owner: true },
  chat: true,
  display: exampleDisplay,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [],
  previousVisit: null,
  chats: {},
};

/** "14:05": an instant's local hours and minutes, as the page writes them, so the tests pass in any time zone. */
const hm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const flush = async (n = 20) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};
const setVisibility = (v: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
};
const becomeVisible = async () => {
  setVisibility('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  await flush();
};

type Step = { seq: number; tookMs?: number } | { status: number } | 'throw';
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const refused = (status: number) => ({ ok: false, status, json: async () => ({}) });

/** A scripted pulse fetcher on a fake clock. When the script runs out, the next pulse waits for ever. */
const rig = (script: Step[]) => {
  const clock = { t: 1_000_000 };
  const urls: string[] = [];
  const sleeps: number[] = [];
  const refresh = vi.fn(async () => {});
  const queue = [...script];
  const fetcher = (url: string) => {
    urls.push(url);
    const step = queue.shift();
    if (step === undefined) return new Promise<never>(() => {});
    if (step === 'throw') return Promise.reject(new Error('offline'));
    if ('status' in step) return Promise.resolve(refused(step.status));
    clock.t += step.tookMs ?? 0;
    return Promise.resolve(ok({ seq: step.seq }));
  };
  const now = () => clock.t;
  const sleep = (ms: number) => {
    sleeps.push(ms);
    clock.t += ms;
    return Promise.resolve();
  };
  return { fetcher, refresh, now, sleep, urls, sleeps, clock };
};

let stop: (() => void) | undefined;
const start = (r: ReturnType<typeof rig>) => {
  const out = startPulse(r.fetcher as never, r.refresh, r.now, r.sleep) as unknown as (() => void) | undefined;
  stop = typeof out === 'function' ? out : undefined;
};

beforeEach(() => {
  setVisibility('visible');
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the pulse loop', () => {
  it('asks for a hold of 45 s with since the last seq it saw', async () => {
    const r = rig([{ seq: 5, tookMs: 45000 }, { seq: 5, tookMs: 45000 }]);
    start(r);
    await flush();
    expect(r.urls.length).toBe(3);
    expect(r.urls[1]).toBe('/api/pulse?since=5&hold=45');
    expect(r.urls[2]).toBe('/api/pulse?since=5&hold=45');
  });

  it('calls refresh once when seq has changed, and not when it is unchanged', async () => {
    const r = rig([{ seq: 5, tookMs: 45000 }, { seq: 5, tookMs: 45000 }, { seq: 5, tookMs: 45000 }, { seq: 6, tookMs: 3000 }]);
    start(r);
    await flush();
    expect(r.urls.length).toBe(5);
    // The first answer sets the baseline and does not refresh; only the move from 5 to 6 does.
    expect(r.refresh.mock.calls.length).toBe(1);
  });

  it('waits the 10 s floor after an answer that is unchanged at once, and not after a full hold', async () => {
    const r = rig([{ seq: 5, tookMs: 45000 }, { seq: 5, tookMs: 0 }, { seq: 5, tookMs: 45000 }]);
    start(r);
    await flush();
    expect(r.urls.length).toBe(4);
    expect(r.sleeps).toEqual([10000]);
  });

  it('waits the 10 s floor after an error', async () => {
    const r = rig([{ seq: 5, tookMs: 45000 }, { status: 503 }, { seq: 5, tookMs: 45000 }]);
    start(r);
    await flush();
    expect(r.urls.length).toBe(4);
    expect(r.sleeps).toEqual([10000]);
  });

  it('stops after two errors in a row, thrown or refused with a status', async () => {
    const r = rig(['throw', { status: 500 }, { seq: 9 }, { seq: 9 }]);
    start(r);
    await flush();
    expect(r.urls.length).toBe(2);
    expect(r.refresh).not.toHaveBeenCalled();
  });

  it('counts only errors in a row: an answer between two errors keeps it going', async () => {
    const r = rig([{ status: 503 }, { seq: 5, tookMs: 45000 }, { status: 503 }, { seq: 5, tookMs: 45000 }]);
    start(r);
    await flush();
    expect(r.urls.length).toBe(5);
  });

  /** A fetcher that always answers an unchanged seq after a full hold, and notes the page's visibility at each request. */
  const endless = () => {
    const clock = { t: 1_000_000 };
    const seen: string[] = [];
    const fetcher = vi.fn(() => {
      seen.push(document.visibilityState);
      clock.t += 45000;
      return Promise.resolve(ok({ seq: 5 }));
    });
    const refresh = vi.fn(async () => {});
    const sleep = vi.fn(async (ms: number) => {
      clock.t += ms;
    });
    return { fetcher, refresh, now: () => clock.t, sleep, seen, urls: [] as string[], sleeps: [] as number[], clock };
  };

  it('starts nothing while the page is hidden, and starts when it is made visible', async () => {
    setVisibility('hidden');
    const r = endless();
    start(r as never);
    await flush(60);
    expect(r.fetcher).not.toHaveBeenCalled();
    await becomeVisible();
    expect(r.fetcher.mock.calls.length).toBeGreaterThan(0);
    expect(r.seen.every((v) => v === 'visible')).toBe(true);
  });

  it('sends no pulse request while hidden, though the server would answer every one', async () => {
    const r = endless();
    start(r as never);
    await flush(10);
    expect(r.fetcher.mock.calls.length).toBeGreaterThan(0);
    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    const n = r.fetcher.mock.calls.length;
    await flush(100);
    expect(r.seen.filter((v) => v === 'hidden')).toEqual([]);
    expect(r.fetcher.mock.calls.length).toBe(n);
  });

  it('a visible event while a hold is in flight leaves exactly one loop', async () => {
    let answer: (v: unknown) => void = () => {};
    const calls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      calls.push(url);
      if (calls.length === 1) return new Promise((res) => (answer = res));
      return new Promise<never>(() => {});
    });
    const r = { fetcher, refresh: vi.fn(async () => {}), now: () => 1_000_000, sleep: vi.fn(async () => {}) };
    start(r as never);
    await flush();
    expect(calls.length).toBe(1);
    await becomeVisible();
    await becomeVisible();
    expect(calls.length).toBe(1);
    answer(ok({ seq: 5 }));
    await flush(60);
    // One loop: the answer leads to exactly one next request.
    expect(calls.length).toBe(2);
  });

  it('restarts when the page is made visible again after two errors stopped it', async () => {
    const r = rig([{ status: 503 }, { status: 503 }, { seq: 7, tookMs: 45000 }]);
    start(r);
    await flush();
    expect(r.urls.length).toBe(2);
    await becomeVisible();
    expect(r.urls.length).toBe(4);
  });

  it.each([401, 403])('a %i stops the loop until the page is next made visible', async (status) => {
    const r = rig([{ status }, { seq: 5, tookMs: 45000 }, { seq: 5, tookMs: 45000 }]);
    start(r);
    await flush();
    expect(r.urls.length).toBe(1);
    expect(r.sleeps).toEqual([]);
    await becomeVisible();
    expect(r.urls.length).toBeGreaterThan(1);
  });

  it('a 403 after good answers stops it at once, without the two-errors count', async () => {
    const r = rig([{ seq: 5, tookMs: 45000 }, { seq: 5, tookMs: 45000 }, { status: 403 }, { seq: 5 }]);
    start(r);
    await flush();
    expect(r.urls.length).toBe(3);
  });
});

describe('the pulse inside load', () => {
  const mountPage = () => {
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    location.hash = '#/';
    resetChatState();
  };
  const fetcherOf = (log: string[], pulse: (url: string) => Promise<unknown>) =>
    vi.fn((url: string) => {
      log.push(url);
      if (url.startsWith('/api/pulse')) return pulse(url);
      if (url === '/api/state') return Promise.resolve(ok(st));
      return Promise.resolve(ok({}));
    });

  const macrotask = () => new Promise((r) => setTimeout(r, 0));

  it('load\'s own requests come first: the pulse request goes out through the fetcher one macrotask after load', async () => {
    mountPage();
    const log: string[] = [];
    await load(fetcherOf(log, () => new Promise(() => {})) as never, vi.fn());
    await flush();
    expect(log.some((u) => u.startsWith('/api/pulse'))).toBe(false);
    await macrotask();
    expect(log.filter((u) => u.startsWith('/api/pulse'))).toEqual(['/api/pulse?since=0&hold=45']);
  });

  it('the loop calls only the injected fetcher and never fetch of its own', async () => {
    mountPage();
    const global = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.reject(new Error('no fetch of its own')));
    const log: string[] = [];
    await load(fetcherOf(log, () => new Promise(() => {})) as never, vi.fn());
    await macrotask();
    await flush();
    expect(log.some((u) => u.startsWith('/api/pulse'))).toBe(true);
    expect(global).not.toHaveBeenCalled();
  });

  it('through the page\'s own fetch helper, as main.js passes it, the pulse request is signed as the state read is', async () => {
    mountPage();
    (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL('https://dash.example.test/');
    signed.length = 0;
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(((url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.startsWith('/api/pulse')) return new Promise(() => {});
      return Promise.resolve(ok(url === '/api/state' ? st : {}));
    }) as never);
    expect(readFileSync(join(import.meta.dirname, '..', 'public', 'app', 'main.js'), 'utf8')).toContain('load((url, init) => pageFetch(url, init))');
    try {
      await load((url, init) => pageFetch(url, init) as never, vi.fn());
      await macrotask();
      await flush();
      const header = (u: string) => new Headers(calls.find((c) => c.url.startsWith(u))?.init?.headers).get(LOCK_HEADER);
      expect(signed).toContain('GET /api/state');
      expect(signed).toContain('GET /api/pulse?since=0&hold=45');
      expect(header('/api/state')).toBe(SIGNED);
      expect(header('/api/pulse')).toBe(SIGNED);
    } finally {
      spy.mockRestore();
      (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL('about:blank');
    }
  });

  it('a changed seq refreshes the state through the same fetcher', async () => {
    mountPage();
    const log: string[] = [];
    let n = 0;
    await load(
      fetcherOf(log, () => {
        n += 1;
        if (n === 1) return Promise.resolve(ok({ seq: 1 }));
        if (n === 2) return Promise.resolve(ok({ seq: 2 }));
        return new Promise(() => {});
      }) as never,
      vi.fn(),
    );
    await macrotask();
    await flush(60);
    // One read at load, then exactly one more for the changed seq.
    expect(log.filter((u) => u === '/api/state').length).toBe(2);
  });

  it('a visible event while the first hold is in flight leaves exactly one loop', async () => {
    mountPage();
    const log: string[] = [];
    let answer: (v: unknown) => void = () => {};
    let n = 0;
    await load(
      fetcherOf(log, () => {
        n += 1;
        if (n === 1) return new Promise((res) => (answer = res));
        return new Promise(() => {});
      }) as never,
      vi.fn(),
    );
    await macrotask();
    await flush();
    await becomeVisible();
    await becomeVisible();
    expect(log.filter((u) => u.startsWith('/api/pulse')).length).toBe(1);
    answer(ok({ seq: 1 }));
    await macrotask();
    await flush(60);
    expect(log.filter((u) => u.startsWith('/api/pulse')).length).toBe(2);
  });

  it('a first state read that fails for want of a network starts the pulse on the first refresh that succeeds', async () => {
    mountPage();
    const log: string[] = [];
    let states = 0;
    const fetcher = vi.fn((url: string) => {
      log.push(url);
      if (url.startsWith('/api/pulse')) return new Promise(() => {});
      if (url === '/api/state') {
        states += 1;
        if (states === 1) return Promise.reject(new Error('offline'));
        return Promise.resolve(ok(st));
      }
      return Promise.resolve(ok({}));
    });
    const page = await load(fetcher as never, vi.fn());
    await macrotask();
    await flush();
    expect(log.some((u) => u.startsWith('/api/pulse'))).toBe(false);
    await page.refresh();
    await macrotask();
    await flush();
    expect(log.filter((u) => u.startsWith('/api/pulse'))).toEqual(['/api/pulse?since=0&hold=45']);
    // A later good refresh starts no second loop.
    await page.refresh();
    await macrotask();
    await flush();
    expect(log.filter((u) => u.startsWith('/api/pulse')).length).toBe(1);
  });

  it.each([401, 403])('a %i state answer starts no pulse', async (status) => {
    mountPage();
    const log: string[] = [];
    const fetcher = vi.fn((url: string) => {
      log.push(url);
      if (url.startsWith('/api/pulse')) return new Promise(() => {});
      if (url === '/api/state') return Promise.resolve(refused(status));
      return Promise.resolve(ok({}));
    });
    const page = await load(fetcher as never, vi.fn());
    await macrotask();
    await flush();
    await page.refresh();
    await macrotask();
    await flush();
    expect(log.some((u) => u.startsWith('/api/pulse'))).toBe(false);
  });

  it('an unchanged state read more than 3 minutes after the Mac was last seen redraws home with the marked line', async () => {
    mountPage();
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    // The display was built at 09:30 UTC, so the page's own stale line stays off throughout.
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
    const withMac = { ...st, receivedAt: '2026-12-02T09:59:00Z', mac: { seenAt: '2026-12-02T09:59:00Z', wake: 'on' } };
    const log: string[] = [];
    const fetcher = vi.fn((url: string) => {
      log.push(url);
      if (url.startsWith('/api/pulse')) return new Promise(() => {});
      if (url === '/api/state') return Promise.resolve(ok(withMac));
      return Promise.resolve(ok({}));
    });
    await load(fetcher as never, vi.fn());
    await flush();
    const words = () => (document.querySelector('.mac-line')?.textContent ?? '').replace(/\s+/g, ' ').trim();
    expect(words()).toBe(`Mac seen ${hm('2026-12-02T09:59:00Z')} · wake on`);
    // Six 60 s refreshes, each reading the same state: the Mac has stopped, so seenAt no longer moves.
    await vi.advanceTimersByTimeAsync(360000);
    expect(log.filter((u) => u === '/api/state').length).toBe(7);
    const el = document.querySelector('.mac-line');
    expect(el?.classList.contains('marked')).toBe(true);
    expect(words()).toBe(`Mac not seen since ${hm('2026-12-02T09:59:00Z')} — 7 min`);
  });

  it('off home, a Mac turning stale with the state unchanged redraws nothing: an open More menu and its focus survive', async () => {
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    resetChatState();
    const moved = new Promise<void>((res) => window.addEventListener('hashchange', () => res(), { once: true }));
    location.hash = '#/item/q-1';
    await moved;
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
    const withMac = { ...st, receivedAt: '2026-12-02T09:59:00Z', mac: { seenAt: '2026-12-02T09:59:00Z', wake: 'on' } };
    const log: string[] = [];
    const fetcher = vi.fn((url: string) => {
      log.push(url);
      if (url.startsWith('/api/pulse')) return new Promise(() => {});
      if (url === '/api/state') return Promise.resolve(ok(withMac));
      return Promise.resolve(ok({}));
    });
    try {
      await load(fetcher as never, vi.fn());
      await flush();
      const more = document.querySelector('button.menu-more') as HTMLButtonElement | null;
      expect(more, 'More').toBeTruthy();
      more!.dispatchEvent(new Event('click', { bubbles: true }));
      await flush();
      const menu = document.querySelector('.menu');
      expect(menu, 'the open menu').toBeTruthy();
      const focused = document.activeElement;
      expect(menu!.contains(focused)).toBe(true);
      // Three 60 s refreshes, each reading the same state; by the third the Mac is past 3 minutes.
      await vi.advanceTimersByTimeAsync(180000);
      await flush();
      expect(log.filter((u) => u === '/api/state').length).toBe(4);
      expect(menu!.isConnected).toBe(true);
      expect(more!.isConnected).toBe(true);
      expect(more!.getAttribute('aria-expanded')).toBe('true');
      expect(document.activeElement).toBe(focused);
    } finally {
      closeMenu();
      vi.useRealTimers();
      const back = new Promise<void>((res) => window.addEventListener('hashchange', () => res(), { once: true }));
      location.hash = '#/';
      await back;
    }
  });

  it('the 60 s refresh still fires with a pulse running', async () => {
    mountPage();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    const log: string[] = [];
    await load(fetcherOf(log, () => new Promise(() => {})) as never, vi.fn());
    await flush();
    const before = log.filter((u) => u === '/api/state').length;
    await vi.advanceTimersByTimeAsync(60000);
    expect(log.filter((u) => u === '/api/state').length).toBe(before + 1);
    expect(log.filter((u) => u.startsWith('/api/pulse')).length).toBe(1);
  });
});

describe('the Mac line on home', () => {
  const NOW = new Date('2026-12-02T03:10:00Z');
  const line = (mac: unknown) => {
    const root = renderHome({ ...st, mac } as never, NOW);
    return root.querySelector('.mac-line');
  };
  const words = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

  it('seen within 3 minutes with the wake on: one plain, unmarked line', () => {
    const el = line({ seenAt: '2026-12-02T03:09:00Z', wake: 'on' });
    expect(words(el)).toBe(`Mac seen ${hm('2026-12-02T03:09:00Z')} · wake on`);
    expect(el?.classList.contains('marked')).toBe(false);
  });

  it('not seen for over 3 minutes: the since-time and the minutes, marked', () => {
    const el = line({ seenAt: '2026-12-02T02:45:00Z', wake: 'on' });
    expect(words(el)).toBe(`Mac not seen since ${hm('2026-12-02T02:45:00Z')} — 25 min`);
    expect(el?.classList.contains('marked')).toBe(true);
  });

  it('exactly 3 minutes is not yet stale', () => {
    const el = line({ seenAt: '2026-12-02T03:07:00Z', wake: 'on' });
    expect(words(el)).toBe(`Mac seen ${hm('2026-12-02T03:07:00Z')} · wake on`);
    expect(el?.classList.contains('marked')).toBe(false);
  });

  it('wake off: the line says so, marked', () => {
    const el = line({ seenAt: '2026-12-02T03:09:00Z', wake: 'off' });
    expect(words(el)).toBe(`Mac seen ${hm('2026-12-02T03:09:00Z')} · wake off: the lead is not told of new items`);
    expect(el?.classList.contains('marked')).toBe(true);
  });

  it.each(['unloaded', 'missing'])('wake %s is marked', (wake) => {
    const el = line({ seenAt: '2026-12-02T03:09:00Z', wake });
    expect(words(el)).toBe(`Mac seen ${hm('2026-12-02T03:09:00Z')} · wake ${wake}: the lead is not told of new items`);
    expect(el?.classList.contains('marked')).toBe(true);
  });

  it('stale and wake off together: the stale wording is the line, marked', () => {
    const el = line({ seenAt: '2026-12-02T02:45:00Z', wake: 'off' });
    expect(words(el)).toBe(`Mac not seen since ${hm('2026-12-02T02:45:00Z')} — 25 min`);
    expect(el?.classList.contains('marked')).toBe(true);
  });

  it('wake unknown is not marked', () => {
    const el = line({ seenAt: '2026-12-02T03:09:00Z', wake: 'unknown' });
    expect(words(el)).toContain('wake unknown');
    expect(el?.classList.contains('marked')).toBe(false);
  });

  it('draws nothing when mac is null, and nothing when it is missing', () => {
    expect(line(null)).toBeNull();
    expect(renderHome(st as never, NOW).querySelector('.mac-line')).toBeNull();
  });
});
