// @vitest-environment happy-dom
// Polish Home: one name for each thing. Needs you, Areas and Not now; no screen reads held or Set aside.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { exampleDisplay } from '../../format/example-display.ts';
import { oneLine } from '../public/app/text.js';
import { itemModel, runOrder, TAP_GUARD_MS } from '../public/app/model.js';
import { renderHome } from '../public/app/view-home.js';
import { renderList } from '../public/app/view-list.js';
import { renderGroup } from '../public/app/view-group.js';
import { renderItem, resetPageMemory } from '../public/app/view-item.js';
import { renderRun } from '../public/app/view-run.js';
import { resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { answeringState, fakeDeps } from './fake-answering.ts';

const NOW = new Date('2026-12-02T12:00:00Z');
const state = (over: Record<string, unknown> = {}) => ({
  me: { label: 'Me', owner: true },
  chat: false,
  display: { ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-02T11:30:00Z' } },
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
  ...over,
});
const text = (n: Element | null) => n?.textContent ?? '';
const order = runOrder(exampleDisplay, null);
// No word boundaries: a card's text runs into its neighbour's (the page draws no spaces between elements).
const BANNED = /held|set aside|waiting on you|remove hold/i;
const clean = (what: string, s: string) => expect(s.match(BANNED), `${what} reads "${s.match(BANNED)?.[0]}"`).toBeNull();

beforeEach(() => {
  resetPageMemory();
  location.hash = '#/';
});
afterEach(() => {
  vi.useRealTimers();
  resetPageMemory();
});

describe('Areas and Needs you', () => {
  it('the needs form titles its section Areas', () => {
    const root = renderHome(state(), NOW);
    const title = root.querySelector('.needs .section-title');
    expect(title, 'the needs section title').not.toBeNull();
    expect(text(title)).toBe('Areas');
  });

  it('the hero label, the list title and the group page section read Needs you', () => {
    const home = renderHome(state(), NOW);
    expect(text(home.querySelector('.hero-label'))).toBe('Needs you');
    const list = renderList(state());
    expect(text(list.querySelector('.list-title'))).toBe('Needs you');
    const group = renderGroup(state(), 'alpha');
    const titles = [...group.querySelectorAll('.section-title')].map(text);
    expect(titles).toContain('Needs you');
  });
});

describe('one place for each name', () => {
  // Tests run from the repository root.
  const appDir = 'site/public/app';
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(dir + '/' + e.name) : e.name.endsWith('.js') ? [dir + '/' + e.name] : []));
  it("each name is written once in the app's source", () => {
    const sources = files(appDir).map((f) => ({ f, s: readFileSync(f, 'utf8') }));
    const where: Record<string, string[]> = {};
    for (const name of ['Needs you', 'Areas', 'Bring back']) {
      const quoted = new RegExp(`(['"\`])${name}\\1`, 'g');
      where[name] = sources.flatMap(({ f, s }) => (s.match(quoted) ?? []).map(() => f));
    }
    // Each name is written in one place; a failure lists the files of every name.
    expect(Object.fromEntries(Object.entries(where).map(([k, v]) => [k, v.length]))).toEqual({ 'Needs you': 1, Areas: 1, 'Bring back': 1 });
  });
});

describe('no screen reads held, Held, Set aside or Waiting on you', () => {
  const held = () => state({ chat: true, holds: [order[0]!] });

  it('Home, the list and a group page', () => {
    clean('Home', text(renderHome(held(), NOW)));
    clean('the list', text(renderList(held())));
    clean('a group page', text(renderGroup(held(), 'alpha')));
    const home = renderHome(held(), NOW);
    expect(text(home.querySelector('.hero-held'))).toBe('1 not now');
  });

  it('a run card with a held item, and the end of a run', () => {
    const second = runOrder(exampleDisplay, null, new Set([order[0]!]))[1]!;
    const card = renderRun(held(), null, second, NOW);
    clean('a run card', text(card));
    expect(text(card.querySelector('.run-count'))).toBe(`${order.length - 1} left · 1 not now`);
    clean('the end of a run', text(renderRun(held(), null, '#end', NOW)));
  });

  it('the end of a run with everything put off says how many are not now', async () => {
    resetCardState();
    try {
      useAnswering((await fakeDeps()).deps);
      const all = runOrder(answeringState({ chat: true }).display, null);
      const end = renderRun(answeringState({ chat: true, holds: all }), null, '#end', NOW);
      expect(text(end.querySelector('.run-end-title'))).toBe(`${all.length} not now`);
      clean('the end of a run', text(end));
    } finally {
      resetCardState();
    }
  });

  it('the held card and its line say Not now and Bring back', () => {
    const root = renderItem(held(), order[0]!, NOW);
    const line = root.querySelector('.held-line')!;
    expect(line).not.toBeNull();
    expect(text(line)).toBe('Not now. It waits at the end of a run until you bring it back.Bring back');
    expect(text(line.querySelector('button.later-lift'))).toBe('Bring back');
    clean('the held card', text(root));
  });

  it('the run line after a Not now reads Not now with the question', () => {
    location.hash = '#/run/' + encodeURIComponent(order[0]!);
    // The hold the page just made: the line lives on the card after it.
    return (async () => {
      const act = { hold: async () => ({ ok: true }), lift: async () => ({ ok: true }), send: async () => ({ ok: true }) } as never;
      const first = renderRun(state({ chat: true }), null, order[0]!, NOW, act);
      const app = document.createElement('main');
      app.id = 'app';
      app.append(first);
      document.body.replaceChildren(app);
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      (first.querySelector('button.menu-more') as HTMLButtonElement).click();
      await vi.advanceTimersByTimeAsync(TAP_GUARD_MS);
      (document.querySelector('.menu button.later-hold') as HTMLButtonElement).click();
      for (let i = 0; i < 30; i++) await Promise.resolve();
      const next = renderRun(state({ chat: true, holds: [order[0]!] }), null, order[1]!, NOW, act);
      const q = oneLine(itemModel(exampleDisplay, order[0]!)!.question);
      const line = next.querySelector('.held-line')!;
      const want = `Not now: "${q}". It waits at the end of this run.`;
      expect(text(line).slice(0, want.length)).toBe(want);
      clean('the run line', text(line));
    })();
  });

  it("More's menu on a held card reads Bring back", async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    resetCardState();
    try {
      useAnswering((await fakeDeps()).deps);
      const on = answeringState({ chat: true });
      const aOrder = runOrder(on.display, null);
      const root = renderItem(answeringState({ chat: true, holds: [aOrder[0]] }), aOrder[0]!, NOW);
      const app = document.createElement('main');
      app.id = 'app';
      app.append(root);
      document.body.replaceChildren(app);
      (root.querySelector('button.menu-more') as HTMLButtonElement).click();
      await vi.advanceTimersByTimeAsync(TAP_GUARD_MS);
      const menu = document.querySelector('.menu')!;
      expect(text(menu.querySelector('button.later-lift'))).toBe('Bring back');
      clean("More's menu", text(menu));
    } finally {
      resetCardState();
    }
  });
});
