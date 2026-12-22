// @vitest-environment happy-dom
// The page on the preview: it opens read-only, with one line above the app, and draws no answer control.
// The preview's own handler (scripts/preview.ts) serves the page's calls; the real lock is not involved.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { previewDisplay, previewHandle, previewWorld } from '../../scripts/preview.ts';
import { h } from '../public/app/h.js';
import { load } from '../public/app/router.js';
import { openLock, resetLock } from '../public/app/lock.js';

// scripts/preview.ts reads project folders through the records adapter, whose core reader cannot load under happy-dom;
// this test never reads a folder, so that one import is stood in for.
vi.mock('../../adapters/records/read.ts', () => ({ readFolder: () => ({ refusal: 'not used here' }) }));

const LINE = 'Preview: nothing can be answered here. Answer in your sessions.';
const CANNOT_OPEN = "This dashboard can't open: answering is off at the site.";
const ORIGIN = 'http://127.0.0.1:8790';
const NOW = new Date('2026-12-21T09:00:00Z');

const realSetTimeout = globalThis.setTimeout;
const wait = (ms = 30) => new Promise((r) => realSetTimeout(r, ms));
const app = () => document.getElementById('app')!;
const lineElements = () => [...document.querySelectorAll('*')].filter((e) => e.children.length === 0 && e.textContent === LINE);

const lockBody = (answering: string) => ({ answering, mode: 'on', project: 'tea-stand', registration: false, rpId: null });
const bodyFetch = (body: unknown) => async () => ({ ok: true, status: 200, json: async () => body });
const credentialsSpy = () => {
  const calls: unknown[] = [];
  return { calls, get: async (o: object) => (calls.push(o), null) };
};
const watch = (p: Promise<void>) => {
  const s = { done: false };
  void p.then(() => (s.done = true));
  return s;
};

const added: [EventTarget, string, any][] = [];

beforeEach(() => {
  for (const target of [window, document] as EventTarget[]) {
    const real = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) added.push([target, type, fn]);
      real(type, fn, o);
    }) as never);
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  resetLock();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
});
afterEach(() => {
  resetLock();
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  vi.restoreAllMocks();
  history.replaceState(null, '', location.pathname);
});

describe('the lock on the preview state', () => {
  it('(e) opens with the line once above the app, no lock screen and no credentials call', async () => {
    const credentials = credentialsSpy();
    const fetcher = vi.fn((_url: string, _init?: object) => bodyFetch(lockBody('preview'))());
    const done = watch(openLock({ fetch: fetcher, credentials, reload: vi.fn() }));
    await wait();
    expect(done.done).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/lock');
    const lines = lineElements();
    expect(lines).toHaveLength(1);
    expect(lines[0]!.className).toBe('tone-neutral');
    // The line sits in a main element, so it gets the page's own side padding, width and top safe area from app.css's `main` rule.
    const wrap = lines[0]!.parentElement!;
    expect(wrap.tagName).toBe('MAIN');
    expect(wrap.id).toBe('');
    expect(wrap.getAttribute('role')).toBe('note');
    expect(wrap.nextElementSibling).toBe(app());
    expect(app().querySelector('[data-screen="lock"]')).toBeNull();
    expect(credentials.calls).toEqual([]);
  });

  it('(f) off-at-site keeps its lock and never opens', async () => {
    const done = watch(openLock({ fetch: bodyFetch(lockBody('off-at-site')), credentials: credentialsSpy(), reload: vi.fn() }));
    await wait();
    expect(done.done).toBe(false);
    expect(app().textContent).toContain(CANNOT_OPEN);
    expect(lineElements()).toHaveLength(0);
  });

  it('(h) opening twice leaves one line', async () => {
    const deps = { fetch: bodyFetch(lockBody('preview')), credentials: credentialsSpy(), reload: vi.fn() };
    const first = watch(openLock(deps));
    await wait();
    expect(first.done).toBe(true);
    resetLock();
    const second = watch(openLock(deps));
    await wait();
    expect(second.done).toBe(true);
    expect(lineElements()).toHaveLength(1);
  });
});

describe('the page loaded through the preview handler', () => {
  it('(g) draws the tea stand\'s first waiting item and no answer control', async () => {
    const built = await previewDisplay({ now: NOW });
    if ('refusal' in built) throw new Error(built.refusal);
    const title = built.display.items[0]!.fields.find((f) => f.name === 'question')!.text;
    const id = built.display.items[0]!.id;
    // The selector is real: the page's own source draws the answer bar with this class.
    expect(readFileSync(join(process.cwd(), 'site', 'public', 'app', 'view-item.js'), 'utf8')).toContain("class: 'answer-bar'");
    const handle = previewHandle(await previewWorld(built.display));
    const fetcher = (url: string, init?: object) => handle(new Request(new URL(url, ORIGIN), init as RequestInit));

    for (const hash of ['#/list', `#/run/${id}`, `#/item/${id}`]) {
      document.body.replaceChildren(h('main', null));
      document.body.firstElementChild!.id = 'app';
      history.replaceState(null, '', location.pathname + hash);
      const opened = watch(openLock({ fetch: fetcher, credentials: credentialsSpy(), reload: vi.fn() }));
      await wait(100);
      expect(opened.done, hash).toBe(true);
      await load(fetcher, vi.fn());
      await wait(100);
      expect(document.body.textContent, hash).toContain(title);
      // With answering null the page still draws the bar's empty frame on the card; it holds no row and no button.
      expect(document.querySelector('.answer-bar button, .answer-bar .answer-row'), hash).toBeNull();
      expect(lineElements(), hash).toHaveLength(1);
      resetLock();
    }
  });

  it('(k) draws the plan view: the Home entry, then the current step at #/plan', async () => {
    const built = await previewDisplay({ now: NOW });
    if ('refusal' in built) throw new Error(built.refusal);
    const plan = built.display.plan!;
    expect(readFileSync(join(process.cwd(), 'site', 'public', 'app', 'view-plan.js'), 'utf8')).toContain("href: '#/plan'");
    const handle = previewHandle(await previewWorld(built.display));
    const fetcher = (url: string, init?: object) => handle(new Request(new URL(url, ORIGIN), init as RequestInit));

    for (const [hash, want] of [['#/', 'a.plan-entry[href="#/plan"]'], ['#/plan', '[data-screen="plan"]']] as const) {
      document.body.replaceChildren(h('main', null));
      document.body.firstElementChild!.id = 'app';
      history.replaceState(null, '', location.pathname + hash);
      const opened = watch(openLock({ fetch: fetcher, credentials: credentialsSpy(), reload: vi.fn() }));
      await wait(100);
      expect(opened.done, hash).toBe(true);
      await load(fetcher, vi.fn());
      await wait(100);
      expect(app().querySelector(want), hash).not.toBeNull();
      if (hash === '#/') expect(app().querySelector('.plan-entry .entry-label')!.textContent).toBe('Plan');
      else expect(app().textContent).toContain(plan.now!.title);
      resetLock();
    }
  });
});
