// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplay } from '../../format/example-display.ts';
import { itemModel, runOrder, TAP_GUARD_MS } from '../public/app/model.js';
import { headLine, oneLine } from '../public/app/text.js';
import { renderItem, resetPageMemory } from '../public/app/view-item.js';
import { renderRun } from '../public/app/view-run.js';
import { resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { answeringState, fakeDeps } from './fake-answering.ts';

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
const openMore = async (root: Element, wait = true) => { const app = document.createElement('main'); app.id = 'app'; app.append(root); document.body.replaceChildren(app); (root.querySelector('button.menu-more') as HTMLButtonElement).click(); if (wait) await (vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(TAP_GUARD_MS) : new Promise((r) => setTimeout(r, 700))); };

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

describe('Not now in a run', () => {
  it('Not now in a run leaves a held line with Undo on the next card', async () => {
    const a = await holdFirst();
    expect(a.calls).toEqual(['hold ' + order[0]]);
    expect(location.hash).toBe(href(order[1]!));
    const held = state({ chat: true, holds: [order[0]!] });
    const u = fakeAct();
    const root = renderRun(held, null, order[1]!, NOW, u.act);
    const line = root.querySelector('.held-line')!;
    expect(line).not.toBeNull();
    const q = oneLine(itemModel(exampleDisplay, order[0]!)!.question);
    expect(text(line).startsWith(`Not now: "${q}". It waits at the end of this run.`)).toBe(true);
    const undo = line.querySelector('button.held-undo') as HTMLButtonElement;
    expect(text(undo)).toBe('Undo');
    undo.click();
    await flush();
    expect(u.calls).toEqual(['lift ' + order[0]]);
    expect(location.hash).toBe(href(order[0]!));
    const other = renderRun(held, null, order[2]!, NOW, u.act);
    expect(other.querySelector('.held-line')).toBeNull();
  });

  it('chat off: no held line, no Undo', async () => {
    await holdFirst();
    const off = state({ chat: false, holds: [order[0]!] });
    for (const root of [renderRun(off, null, order[1]!, NOW), renderRun(off, null, order[0]!, NOW), renderItem(off, order[0]!, NOW)]) {
      expect(root.querySelector('.held-line, .held-undo, .later-lift, .later-hold')).toBeNull();
    }
  });

  it('a double tap holds one', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    location.hash = href(order[0]!);
    const a = fakeAct();
    const root = renderRun(state({ chat: true }), null, order[0]!, NOW, a.act);
    await openMore(root);
    const b = holdButton();
    b.click();
    b.click();
    await flush();
    expect(a.calls).toEqual(['hold ' + order[0]]);
    const next = renderRun(state({ chat: true, holds: [order[0]!] }), null, order[1]!, NOW, a.act);
    await openMore(next, false);
    expect(holdButton().disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(TAP_GUARD_MS);
    expect(holdButton().disabled).toBe(false);
  });

  it('a redraw while the hold is in flight draws the button disabled', async () => {
    location.hash = href(order[0]!);
    let done: (r: unknown) => void = () => {};
    const slow = new Promise((r) => (done = r));
    const act = { hold: () => slow, lift: () => slow, send: async () => ({ ok: true }) } as never;
    const root = renderRun(state({ chat: true }), null, order[0]!, NOW, act);
    await openMore(root);
    holdButton().click();
    await flush();
    await openMore(renderRun(state({ chat: true }), null, order[0]!, NOW, act), false);
    expect(holdButton().disabled).toBe(true);
    done({ ok: true });
    await flush();
  });
});

describe('the run counter and Back after a hold', () => {
  it('the counter says the held part', () => {
    const second = runOrder(exampleDisplay, null, new Set(['q-1']))[1]!;
    const n = order.length;
    const one = renderRun(state({ chat: true, holds: ['q-1'] }), null, second, NOW);
    expect(text(one.querySelector('.run-count')!)).toBe(`${n - 1} left · 1 not now`);
    const none = renderRun(state({ chat: true }), null, order[1]!, NOW);
    expect(text(none.querySelector('.run-count')!)).toBe(`${n} left`);
  });

  it('Back from the card after a hold goes to the held card', async () => {
    await holdFirst();
    const root = renderRun(state({ chat: true, holds: [order[0]!] }), null, order[1]!, NOW);
    expect(root.querySelector('a.run-back')!.getAttribute('href')).toBe(href(order[0]!));
  });
});

describe('a held card', () => {
  it('a held card shows its hold in the card, not the bar', async () => {
    const held = state({ chat: true, holds: ['q-1'] });
    for (const root of [renderRun(held, null, 'q-1', NOW), renderItem(held, 'q-1', NOW)]) {
      const line = root.querySelector('.held-line')!;
      expect(text(line)).toBe('Not now. It waits at the end of a run until you bring it back.Bring back');
      expect(text(line.querySelector('button.later-lift')!)).toBe('Bring back');
      await openMore(root, false);
      const menu = document.querySelector('.menu')!;
      expect(menu.querySelector('a.later-chat')).not.toBeNull();
      expect(menu.querySelector('button.later-lift, button.later-hold')).toBeNull();
    }
  });
});

describe('the end of a run', () => {
  const n = order.length;
  it('the end of a run with answering off', () => {
    const root = renderRun(state(), null, '#end', NOW);
    expect(text(root.querySelector('.run-end-title')!)).toBe("That's the end of the run.");
    expect(text(root.querySelector('.run-end p')!)).toBe(`${n} still wait for your answer. You answer in ${exampleDisplay.vocab.answerPlace}.`);
    expect(text(root.querySelector('a[href="#/list"].start-list, .run-end a[href="#/list"]')!)).toBe('See the list');
    expect(text(root.querySelector('a.start-home[href="#/"]')!)).toBe('Home');
  });

  it('says it in the singular for one, and drops the line for none', () => {
    const one = { ...exampleDisplay, items: [exampleDisplay.items[0]!] };
    expect(text(renderRun(state({ display: one }), null, '#end', NOW).querySelector('.run-end p')!)).toBe(`1 still waits for your answer. You answer in ${exampleDisplay.vocab.answerPlace}.`);
    const none = { ...exampleDisplay, items: [] };
    expect(renderRun(state({ display: none }), null, '#end', NOW).querySelector('.run-end p')).toBeNull();
  });

  it('with answering on it says what is left', () => {
    const root = renderRun(answeringState(), null, '#end', NOW);
    expect(text(root.querySelector('.run-end-title')!)).toBe('5 left');
  });
});

describe('later cases 1', () => {
  const heldState = (...ids: string[]) => state({ chat: true, holds: ids });
  const failed = { ok: false, reason: 'failed' };

  it('a redraw while a hold is in flight, then a failed write, leaves the shown button enabled with the line', async () => {
    location.hash = href(order[0]!);
    let done: (r: unknown) => void = () => {};
    const slow = new Promise((r) => (done = r));
    const act = { hold: () => slow, lift: () => slow, send: async () => ({ ok: true }) } as never;
    await openMore(renderRun(state({ chat: true }), null, order[0]!, NOW, act));
    holdButton().click();
    await flush();
    const shown = renderRun(state({ chat: true }), null, order[0]!, NOW, act);
    await openMore(shown, false);
    expect(holdButton().disabled).toBe(true);
    done(failed);
    await flush();
    expect(holdButton().disabled).toBe(false);
    expect(text(document.body)).toContain("Couldn't reach the dashboard. Try again.");
  });

  it('Undo inside the guard, then the guard timer, leaves Not now enabled after a failed Undo', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    await holdFirst();
    let done: (r: unknown) => void = () => {};
    const slow = new Promise((r) => (done = r));
    const act = { hold: async () => ({ ok: true }), lift: () => slow, send: async () => ({ ok: true }) } as never;
    const root = renderRun(heldState(order[0]!), null, order[1]!, NOW, act);
    (root.querySelector('button.held-undo') as HTMLButtonElement).click();
    await flush();
    await vi.advanceTimersByTimeAsync(TAP_GUARD_MS);
    done(failed);
    await flush();
    await openMore(root, false);
    expect(holdButton().disabled).toBe(false);
  });

  it('Back goes to the held card only while it is in this run, and at any index', async () => {
    await holdFirst();
    const gone = { ...exampleDisplay, items: exampleDisplay.items.filter((i) => i.id !== order[0]) };
    const root = renderRun(state({ chat: true, holds: [order[0]!], display: gone }), null, order[1]!, NOW);
    expect(root.querySelector('.run-back')!.getAttribute('href')).not.toBe(href(order[0]!));
    resetPageMemory();
    location.hash = href(order[2]!);
    const a = fakeAct();
    await openMore(renderRun(state({ chat: true }), null, order[2]!, NOW, a.act));
    holdButton().click();
    await flush();
    const next = renderRun(heldState(order[2]!), null, order[3]!, NOW);
    expect(next.querySelector('a.run-back')!.getAttribute('href')).toBe(href(order[2]!));
  });

  it('a double tap on Undo sends one lift; a failed Undo does not move and enables Undo again', async () => {
    await holdFirst();
    const u = fakeAct();
    const root = renderRun(heldState(order[0]!), null, order[1]!, NOW, u.act);
    const undo = root.querySelector('button.held-undo') as HTMLButtonElement;
    undo.click();
    await flush();
    undo.click();
    await flush();
    expect(u.calls).toEqual(['lift ' + order[0]]);
    expect(location.hash).toBe(href(order[0]!));
    resetPageMemory();
    await holdFirst();
    const bad = fakeAct(failed);
    const there = location.hash;
    const r2 = renderRun(heldState(order[0]!), null, order[1]!, NOW, bad.act);
    document.body.replaceChildren(r2);
    const u2 = r2.querySelector('button.held-undo') as HTMLButtonElement;
    u2.click();
    await flush();
    expect(location.hash).toBe(there);
    expect(u2.disabled).toBe(false);
    expect(text(r2.querySelector('.held-line')!)).toContain('Not now: "');
    expect(text(r2.querySelector('.held-line')!)).toContain("Couldn't reach the dashboard. Try again.");
  });

  it('the held line is a div, so a failure line is no paragraph in a paragraph', () => {
    const root = renderRun(heldState('q-1'), null, 'q-1', NOW);
    expect(root.querySelector('div.held-line')).not.toBeNull();
    expect(root.querySelector('p.held-line')).toBeNull();
  });

  it('resetPageMemory stops a pending guard timer', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    await holdFirst();
    renderRun(heldState(order[0]!), null, order[1]!, NOW);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    resetPageMemory();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('A run card with nothing to add', () => {
  it('a run card with no held line has no stray text', () => {
    for (const chat of [false, true]) {
      location.hash = href(order[0]!);
      const root = renderRun(state({ chat }), null, order[0]!, NOW, fakeAct().act);
      const card = root.querySelector('.run-card')!;
      expect(Array.from(card.childNodes).filter((n) => n.nodeType === 3)).toEqual([]);
      expect(text(card)).not.toContain('null');
    }
  });
});

describe('fix wave', () => {
  const heldState = (...ids: string[]) => state({ chat: true, holds: ids });
  const n = order.length;

  it('the counter is the cards left and held, the same on the held card', async () => {
    await holdFirst();
    const count = (root: Element) => text(root.querySelector('.run-count')!);
    const bar = (root: Element) => root.querySelector('.run-bar')!;
    const next = renderRun(heldState(order[0]!), null, order[1]!, NOW);
    expect(count(next)).toBe(`${n - 1} left · 1 not now`);
    expect(bar(next).getAttribute('aria-valuenow')).toBe('1');
    expect(bar(next).classList.contains(`bar-${Math.round((1 / n) * 20) * 5}`)).toBe(true);
    const heldCard = renderRun(heldState(order[0]!), null, order[0]!, NOW);
    expect(count(heldCard)).toBe(`${n - 1} left · 1 not now`);
    expect(bar(heldCard).getAttribute('aria-valuenow')).toBe(String(n));
  });

  it('walking a run with one card held, every card shows the same count', () => {
    const held = runOrder(exampleDisplay, null, new Set([order[0]!]));
    const seen = held.map((id) => text(renderRun(heldState(order[0]!), null, id, NOW).querySelector('.run-count')!));
    expect(seen.length).toBe(n);
    expect(new Set(seen).size).toBe(1);
    expect(seen).toEqual(held.map(() => `${n - 1} left · 1 not now`));
  });

  it('the guard holds whatever card is drawn in its window, not only the expected next one', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    await holdFirst();
    const gone = { ...exampleDisplay, items: exampleDisplay.items.filter((i) => i.id !== order[1]) };
    const a = fakeAct();
    const root = renderRun(state({ chat: true, holds: [order[0]!], display: gone }), null, order[1]!, NOW, a.act);
    const drawn = root.querySelector('.run-card')!.getAttribute('data-item');
    expect(drawn).not.toBe(order[1]);
    await openMore(root, false);
    expect(holdButton().disabled).toBe(true);
    holdButton().click();
    await flush();
    expect(a.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(TAP_GUARD_MS);
    expect(holdButton().disabled).toBe(false);
  });

  it("the held line's question is cut to one line", async () => {
    const long = 'word '.repeat(150).trim();
    const display = { ...exampleDisplay, items: exampleDisplay.items.map((i) => (i.id === order[0] ? { ...i, fields: i.fields.map((f) => (f.name === 'question' ? { ...f, text: long } : f)) } : i)) };
    location.hash = href(order[0]!);
    await openMore(renderRun(state({ chat: true, display }), null, order[0]!, NOW, fakeAct().act));
    holdButton().click();
    await flush();
    const line = renderRun(state({ chat: true, holds: [order[0]!], display }), null, order[1]!, NOW).querySelector('.held-line')!;
    const q = line.querySelector('.held-q')!;
    expect(text(q)).toBe(`Not now: "${headLine(long)}".`);
    expect(headLine(long).length).toBeLessThan(oneLine(long).length);
    expect(text(line).startsWith(`Not now: "${headLine(long)}". It waits at the end of this run.`)).toBe(true);
  });

  it('resetPageMemory during a write: the write that settles after it changes nothing', async () => {
    location.hash = href(order[0]!);
    let done: (r: unknown) => void = () => {};
    const slow = new Promise((r) => (done = r));
    const calls: string[] = [];
    const act = { hold: (id: string) => (calls.push(id), slow), lift: () => slow, send: async () => ({ ok: true }) } as never;
    await openMore(renderRun(state({ chat: true }), null, order[0]!, NOW, act));
    holdButton().click();
    await flush();
    resetPageMemory();
    location.hash = href(order[2]!);
    done({ ok: true });
    await flush();
    expect(location.hash).toBe(href(order[2]!));
    let again: (r: unknown) => void = () => {};
    const pending = new Promise((r) => (again = r));
    const act2 = { hold: (id: string) => (calls.push(id), pending), lift: () => pending, send: async () => ({ ok: true }) } as never;
    await openMore(renderRun(state({ chat: true }), null, order[2]!, NOW, act2));
    holdButton().click();
    await flush();
    await openMore(renderRun(state({ chat: true }), null, order[2]!, NOW, act2), false);
    const redrawn = holdButton();
    expect(redrawn.disabled).toBe(true);
    redrawn.click();
    await flush();
    expect(calls).toEqual([order[0], order[2]]);
    again({ ok: false, reason: 'failed' });
    await flush();
  });

  it('answering on: a held card draws as before, Bring back in More, no held line, no Undo', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    resetCardState();
    try {
      useAnswering((await fakeDeps()).deps);
      const on = (over: Record<string, unknown> = {}) => answeringState({ chat: true, ...over });
      const aOrder = runOrder(on().display, null);
      const held = on({ holds: [aOrder[0]] });
      for (const root of [renderRun(held, aOrder[0]!, null, NOW), renderItem(held, aOrder[0]!, NOW)]) {
        expect(root.querySelector('.answer-rows')).not.toBeNull();
        expect(root.querySelector('.held-line')).toBeNull();
        await openMore(root, false);
        const later = document.querySelector('.menu')!;
        expect(text(later.querySelector('a.later-chat')!)).toBe('Chat');
        expect(text(later.querySelector('button.later-lift')!)).toBe('Bring back');
        expect(later.querySelector('button.later-hold')).toBeNull();
      }
      location.hash = '#/run/' + encodeURIComponent(aOrder[0]!);
      const a = fakeAct();
      const first = renderRun(on(), aOrder[0]!, null, NOW, a.act);
      expect(first.querySelector('.answer-rows')).not.toBeNull();
      await openMore(first);
      holdButton().click();
      await flush();
      expect(a.calls).toEqual(['hold ' + aOrder[0]]);
      expect(location.hash).toBe('#/run/' + encodeURIComponent(aOrder[1]!));
      const next = renderRun(on({ holds: [aOrder[0]] }), aOrder[1]!, null, NOW, a.act);
      expect(next.querySelector('.answer-rows')).not.toBeNull();
      expect(next.querySelector('.held-line, .held-undo')).toBeNull();
      // Back on the first card of the new order is the old order's: none.
      expect(next.querySelector('a.run-back')).toBeNull();
      expect(next.querySelector('span.run-back[aria-disabled="true"]')).not.toBeNull();
    } finally {
      resetCardState();
    }
  });

  /** Answering on with a fresh plug; runs the body, then clears the card state. */
  const answering = async (body: (on: (over?: Record<string, unknown>) => any, aOrder: string[]) => Promise<void>) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    resetCardState();
    try {
      useAnswering((await fakeDeps()).deps);
      const on = (over: Record<string, unknown> = {}) => answeringState({ chat: true, ...over });
      await body(on, runOrder(on().display, null));
    } finally {
      resetCardState();
    }
  };
  const runHash = (id: string) => '#/run/' + encodeURIComponent(id);

  it("answering on: after a Not now from an open card the next open card's Not now is live after 600 ms", () =>
    answering(async (on, aOrder) => {
      location.hash = runHash(aOrder[0]!);
      const a = fakeAct();
      const first = renderRun(on(), aOrder[0]!, null, NOW, a.act);
      expect(first.querySelector('.answer-rows')).not.toBeNull();
      await openMore(first);
      holdButton().click();
      await flush();
      expect(location.hash).toBe(runHash(aOrder[1]!));
      const next = renderRun(on({ holds: [aOrder[0]] }), aOrder[1]!, null, NOW, a.act);
      expect(next.querySelector('.answer-rows')).not.toBeNull();
      await openMore(next, false);
      expect(holdButton().disabled).toBe(true);
      await vi.advanceTimersByTimeAsync(TAP_GUARD_MS);
      expect(holdButton().disabled).toBe(false);
      holdButton().click();
      await flush();
      expect(a.calls).toEqual(['hold ' + aOrder[0], 'hold ' + aOrder[1]]);
    }));

  it("answering on: a hold pending on one open card leaves another open card's Bring back live", () =>
    answering(async (on, aOrder) => {
      location.hash = runHash(aOrder[0]!);
      let done: (r: unknown) => void = () => {};
      const slow = new Promise((r) => (done = r));
      const act = { hold: () => slow, lift: async () => ({ ok: true }), send: async () => ({ ok: true }) } as never;
      const pending = renderRun(on(), aOrder[0]!, null, NOW, act);
      expect(pending.querySelector('.answer-rows')).not.toBeNull();
      await openMore(pending);
      const pressed = holdButton();
      pressed.click();
      await flush();
      expect(pressed.disabled).toBe(true);
      const other = renderItem(on({ holds: [aOrder[1]] }), aOrder[1]!, NOW, act);
      expect(other.querySelector('.answer-rows')).not.toBeNull();
      await openMore(other, false);
      const lift = document.querySelector('.menu button.later-lift') as HTMLButtonElement;
      expect(lift).not.toBeNull();
      expect(lift.disabled).toBe(false);
      done({ ok: false, reason: 'failed' });
      await flush();
    }));
});
