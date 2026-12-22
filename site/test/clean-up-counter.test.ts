// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplay } from '../../format/example-display.ts';
import { runOrder } from '../public/app/model.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { renderRun } from '../public/app/view-run.js';

// The helpers, as in page-fixes-run.test.ts.
const state = (over: Record<string, unknown> = {}) => ({
  me: { label: 'Me', owner: true },
  chat: false,
  display: exampleDisplay,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
  ...over,
});
const NOW = new Date('2026-12-02T12:00:00Z');
const text = (n: Element) => n.textContent ?? '';
const order = runOrder(exampleDisplay, null);
const href = (id: string) => '#/run/' + encodeURIComponent(id);
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const fakeAct = (result: unknown = { ok: true }) => {
  const calls: string[] = [];
  const act = {
    hold: async (id: string) => (calls.push('hold ' + id), result),
    lift: async (id: string) => (calls.push('lift ' + id), result),
    send: async () => ({ ok: true }),
  };
  return { act: act as never, calls };
};
/** Writes that keep the holds they leave behind, and a state drawn from them, as a redraw would get it. */
const server = (start: string[]) => {
  const holds = [...start];
  const calls: string[] = [];
  const act = {
    hold: async (id: string) => (calls.push('hold ' + id), holds.includes(id) || holds.push(id), { ok: true }),
    lift: async (id: string) => (calls.push('lift ' + id), holds.includes(id) && holds.splice(holds.indexOf(id), 1), { ok: true }),
    send: async () => ({ ok: true }),
  };
  return { act: act as never, calls, state: () => state({ chat: true, holds: [...holds] }) };
};
const holdButton = () => document.querySelector('.menu button.later-hold') as HTMLButtonElement;
const openMore = async (root: Element) => { const app = document.createElement('main'); app.id = 'app'; app.append(root); document.body.replaceChildren(app); (root.querySelector('button.menu-more') as HTMLButtonElement).click(); await new Promise((r) => setTimeout(r, 700)); };
const count = (root: Element) => text(root.querySelector('.run-count')!);
const END = '#end';
const n = order.length;

beforeEach(() => {
  resetPageMemory();
  location.hash = '#/';
});
afterEach(() => {
  vi.useRealTimers();
  resetPageMemory();
});

/** Holds order[0] from its run card and returns the written calls. */
async function holdFirst() {
  location.hash = href(order[0]!);
  const a = fakeAct();
  const root = renderRun(state({ chat: true }), null, order[0]!, NOW, a.act);
  await openMore(root);
  holdButton().click();
  await flush();
  return a;
}

describe('the run counter: left and held', () => {
  it('a run of n with nothing held reads "n left" on every card and at the end', () => {
    const seen = [...order, END].map((id) => count(renderRun(state({ chat: true }), null, id, NOW)));
    expect(seen).toEqual([...order, END].map(() => `${n} left`));
  });

  it('Not now lowers left by one and raises held by one', async () => {
    const a = await holdFirst();
    expect(a.calls).toEqual(['hold ' + order[0]]);
    const next = renderRun(state({ chat: true, holds: [order[0]!] }), null, order[1]!, NOW);
    expect(count(next)).toBe(`${n - 1} left · 1 not now`);
  });

  it('Next and Back leave the count alone', () => {
    const held = runOrder(exampleDisplay, null, new Set([order[0]!]));
    const st = state({ chat: true, holds: [order[0]!] });
    const seen = [...held, END].map((id) => count(renderRun(st, null, id, NOW)));
    expect(seen).toEqual([...held, END].map(() => `${n - 1} left · 1 not now`));
  });

  it('Undo raises left again', async () => {
    await holdFirst();
    const s = server([order[0]!]);
    const root = renderRun(s.state(), null, order[1]!, NOW, s.act);
    expect(count(root)).toBe(`${n - 1} left · 1 not now`);
    const undo = root.querySelector('.held-line button.held-undo') as HTMLButtonElement;
    undo.click();
    await flush();
    // The redraw is drawn from the holds the writes left behind.
    expect(count(renderRun(s.state(), null, order[0]!, NOW))).toBe(`${n} left`);
    expect(s.calls).toEqual(['lift ' + order[0]]);
  });

  it('Bring back raises left by one and lowers not now by one', async () => {
    location.hash = href(order[0]!);
    const s = server([order[0]!]);
    const root = renderRun(s.state(), null, order[0]!, NOW, s.act);
    expect(count(root)).toBe(`${n - 1} left · 1 not now`);
    const lift = root.querySelector('.held-line button.later-lift') as HTMLButtonElement;
    lift.click();
    await flush();
    expect(count(renderRun(s.state(), null, order[0]!, NOW))).toBe(`${n} left`);
    expect(s.calls).toEqual(['lift ' + order[0]]);
  });

  it('answering lowers left', () => {
    const gone = { ...exampleDisplay, items: exampleDisplay.items.filter((i) => i.id !== order[0]) };
    const root = renderRun(state({ chat: true, display: gone }), null, order[1]!, NOW);
    expect(count(root)).toBe(`${n - 1} left`);
  });

  it('every card not now: "0 left · n not now" on each card and at the end', () => {
    const st = state({ chat: true, holds: [...order] });
    const held = runOrder(exampleDisplay, null, new Set(order));
    const seen = [...held, END].map((id) => count(renderRun(st, null, id, NOW)));
    expect(seen).toEqual([...held, END].map(() => `0 left · ${n} not now`));
  });

  it('a group run counts its own cards only', () => {
    expect(count(renderRun(state(), 'beta'))).toBe('2 left');
  });
});
