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
const holdButton = () => document.querySelector('.menu button.later-hold') as HTMLButtonElement;
const openMore = async (root: Element) => { const app = document.createElement('main'); app.id = 'app'; app.append(root); document.body.replaceChildren(app); (root.querySelector('button.menu-more') as HTMLButtonElement).click(); await new Promise((r) => setTimeout(r, 700)); };

beforeEach(() => {
  resetPageMemory();
  location.hash = '#/';
});
afterEach(() => {
  vi.useRealTimers();
  resetPageMemory();
});

/** Holds order[k] from its run card and returns the written calls. */
async function holdAt(k: number) {
  location.hash = href(order[k]!);
  const a = fakeAct();
  const root = renderRun(state({ chat: true }), null, order[k]!, NOW, a.act);
  await openMore(root);
  holdButton().click();
  await flush();
  return a;
}
const holdFirst = () => holdAt(0);

/** An act whose lift waits until the test settles it. */
const deferredAct = () => {
  const calls: string[] = [];
  let settle: (r: unknown) => void = () => {};
  const act = {
    hold: async (id: string) => (calls.push('hold ' + id), { ok: true }),
    lift: (id: string) => {
      calls.push('lift ' + id);
      return new Promise((r) => {
        settle = r;
      });
    },
    send: async () => ({ ok: true }),
  };
  return { act: act as never, calls, settle: (r: unknown) => settle(r) };
};

const heldState = (...ids: string[]) => state({ chat: true, holds: ids });

describe('a refresh during an Undo', () => {
  it('a refresh during an Undo: the redrawn Undo is dead once the lift lands, and a tap sends no second lift', async () => {
    await holdFirst();
    const d = deferredAct();
    const first = renderRun(heldState(order[0]!), null, order[1]!, NOW, d.act);
    (first.querySelector('button.held-undo') as HTMLButtonElement).click();
    await flush();
    const again = renderRun(heldState(order[0]!), null, order[1]!, NOW, d.act);
    document.body.replaceChildren(again);
    d.settle({ ok: true });
    await flush();
    const undo = again.querySelector('button.held-undo') as HTMLButtonElement;
    expect(undo.disabled).toBe(true);
    undo.click();
    await flush();
    expect(d.calls).toEqual(['lift ' + order[0]]);
  });

  it('a refresh during an Undo that fails: the redrawn Undo comes back live with its line', async () => {
    await holdFirst();
    const d = deferredAct();
    const first = renderRun(heldState(order[0]!), null, order[1]!, NOW, d.act);
    (first.querySelector('button.held-undo') as HTMLButtonElement).click();
    await flush();
    const again = renderRun(heldState(order[0]!), null, order[1]!, NOW, d.act);
    document.body.replaceChildren(again);
    d.settle({ ok: false, reason: 'failed' });
    await flush();
    const undo = again.querySelector('button.held-undo') as HTMLButtonElement;
    expect(undo.disabled).toBe(false);
    expect(text(again.querySelector('.write-failed')!)).toBe("Couldn't reach the dashboard. Try again.");
  });
});

describe('Back on the card just held', () => {
  it('Back from the card just held goes to where he was before it', async () => {
    await holdAt(1);
    expect(location.hash).toBe(href(order[2]!));
    const root = renderRun(heldState(order[1]!), null, order[1]!, NOW);
    const back = root.querySelector('a.run-back') as HTMLAnchorElement;
    expect(back).not.toBeNull();
    expect(back.getAttribute('href')).toBe(href(order[0]!));
  });

  it('…and is dimmed when the held card was the first', async () => {
    await holdFirst();
    const root = renderRun(heldState(order[0]!), null, order[0]!, NOW);
    expect(root.querySelector('a.run-back')).toBeNull();
    expect(root.querySelector('span.run-back[aria-disabled="true"]')).not.toBeNull();
  });

  it('…and Next is unchanged', async () => {
    await holdAt(1);
    const held = runOrder(exampleDisplay, null, new Set([order[1]!]));
    const at = held.indexOf(order[1]!);
    const root = renderRun(heldState(order[1]!), null, order[1]!, NOW);
    const next = root.querySelector('a.run-next') as HTMLAnchorElement;
    expect(next.getAttribute('href')).toBe(href(held[at + 1] ?? '#end'));
  });

  it('another held card keeps the order\'s Back', async () => {
    await holdFirst();
    const held = runOrder(exampleDisplay, null, new Set([order[0]!, order[3]!]));
    const at = held.indexOf(order[3]!);
    expect(at).toBeGreaterThan(0);
    const root = renderRun(heldState(order[0]!, order[3]!), null, order[3]!, NOW);
    const back = root.querySelector('a.run-back') as HTMLAnchorElement;
    expect(back.getAttribute('href')).toBe(href(held[at - 1]!));
  });

  it('…and goes to the last card not held when the card just held was the last one', async () => {
    const lastAt = order.length - 1;
    const end = order[lastAt]!;
    await holdAt(lastAt);
    expect(location.hash).toBe(href('#end'));
    // An earlier held card sits just before the card just held, so the order's neighbour is a held card.
    const held = runOrder(exampleDisplay, null, new Set([order[0]!, end]));
    expect(held[held.indexOf(end) - 1]).toBe(order[0]);
    const root = renderRun(heldState(order[0]!, end), null, end, NOW);
    const back = root.querySelector('a.run-back') as HTMLAnchorElement;
    expect(back).not.toBeNull();
    expect(back.getAttribute('href')).toBe(href(order[lastAt - 1]!));
  });

  it('…and keeps the order\'s Back when the card it moved on to is held too, never the card on screen', async () => {
    const a = order[1]!;
    const b = order[2]!;
    await holdAt(1);
    expect(location.hash).toBe(href(b));
    // B held later by a hold that leaves the last hold alone: both held, B just after A at the end.
    const held = runOrder(exampleDisplay, null, new Set([a, b]));
    const at = held.indexOf(a);
    expect(held[at + 1]).toBe(b);
    const root = renderRun(heldState(a, b), null, a, NOW);
    const back = root.querySelector('.run-back')!;
    expect(back.getAttribute('href')).not.toBe(href(a));
    if (at > 0) expect(back.getAttribute('href')).toBe(href(held[at - 1]!));
    else expect(back.matches('span.run-back[aria-disabled="true"]')).toBe(true);
  });
});
