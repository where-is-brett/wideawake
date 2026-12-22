// @vitest-environment happy-dom
import { h } from '../public/app/h.js';
import { exampleDisplay } from '../../format/example-display.ts';
import { renderItem, resetPageMemory } from '../public/app/view-item.js';
import { renderList } from '../public/app/view-list.js';
import { renderRun } from '../public/app/view-run.js';
import { runOrder } from '../public/app/model.js';
import { load } from '../public/app/router.js';
import { readFileSync } from 'node:fs';

beforeEach(() => resetPageMemory());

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
const text = (n: Element) => n.textContent ?? '';
const openMore = async (root: Element) => { const app = document.createElement('main'); app.id = 'app'; app.append(root); document.body.replaceChildren(app); (root.querySelector('button.menu-more') as HTMLButtonElement).click(); await new Promise((r) => setTimeout(r, 700)); };
const withItem = (id: string, fields: { name: string; text: string }[]) => ({
  ...exampleDisplay,
  items: [{ ...exampleDisplay.items[0]!, id, fields }],
});

describe('renderItem', () => {
  it('puts the proposal first with the Recommended pill', () => {
    const root = renderItem(state(), 'q-1');
    const cards = [...root.querySelectorAll('.option')];
    expect(text(cards[0]!)).toContain('No, email only.');
    expect(text(cards[0]!)).toContain('Recommended');
    expect(root.querySelectorAll('.pill').length).toBe(1);
  });

  it('lists other options as plain cards and drops one equal to the proposal', () => {
    const display = withItem('x', [
      { name: 'question', text: 'Q?' },
      { name: 'proposal', text: 'At once.' },
      { name: 'option', text: 'at ONCE' },
      { name: 'option', text: 'Held until opening' },
    ]);
    const root = renderItem(state({ display }), 'x');
    const others = [...root.querySelectorAll('.option.other')].map(text);
    expect(others).toEqual(['Held until opening']);
  });

  it('shows markup as text', () => {
    const root = renderItem(state(), 'q-3');
    expect(text(root.querySelector('.question')!)).toContain('<b>markup</b>');
    expect(root.querySelector('.question b')).toBeNull();
    expect(root.querySelector('b')).toBeNull();
  });

  it('draws no numbers or letters before an option, in any element', () => {
    for (const it of exampleDisplay.items) {
      const root = renderItem(state(), it.id);
      for (const el of [root, ...root.querySelectorAll('*')]) {
        expect(text(el)).not.toMatch(/^\s*(\d+|[A-D])[.)]\s/);
      }
    }
    const own = h('div', null, h('span', null, '1.'), ' No, email only.');
    expect(text(own)).toMatch(/^\s*(\d+|[A-D])[.)]\s/);
  });

  it('shows More about this rows in the fixed order, skipping empty ones', () => {
    const display = withItem('y', [
      { name: 'asked', text: 'A' },
      { name: 'question', text: 'Q?' },
      { name: 'context', text: 'C' },
      { name: 'why', text: 'W' },
      { name: 'otherwise', text: 'O' },
    ]);
    const root = renderItem(state({ display }), 'y');
    const labels = [...root.querySelectorAll('.more-row .more-label')].map(text);
    expect(labels).toEqual(['Why', 'If otherwise', 'Where this sits', 'Asked', 'What waits on it']);
    expect(text(root.querySelector('.more-toggle')!)).toContain('More about this');
  });

  it('expands and collapses More about this', () => {
    const root = renderItem(state(), 'q-1');
    const toggle = root.querySelector('.more-toggle') as HTMLElement;
    expect(root.classList.contains('expanded')).toBe(false);
    toggle.click();
    expect(root.classList.contains('expanded')).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    toggle.click();
    expect(root.classList.contains('expanded')).toBe(false);
  });

  it('draws no answer footer on a card he cannot answer on the page: no label, name, Copy name or read-back, and an empty bar', () => {
    for (const root of [renderItem(state(), 'q-1'), renderItem(state(), 'q-3'), renderRun(state(), null)]) {
      for (const sel of ['.answer-label', '.answer-at', 'button.copy', '.copy', '.readback']) {
        expect(root.querySelector(sel), sel).toBeNull();
      }
      expect(text(root)).not.toContain('Copy name');
      expect(text(root)).not.toContain('bare yes is read back');
      const bars = root.querySelectorAll('.answer-bar');
      expect(bars.length).toBe(1);
      const bar = bars[0] as HTMLElement;
      expect(bar.tagName).toBe('DIV');
      expect(bar.childElementCount).toBe(0);
      expect(bar.textContent).toBe('');
    }
  });

  it('always has a visible way back to the list, on desktop too', () => {
    const root = renderItem(state(), 'q-1');
    expect(root.querySelector('a.close[href="#/list"]')).not.toBeNull();
    const css = readFileSync(process.cwd() + '/site/public/app.css', 'utf8');
    const desktop = css.slice(css.indexOf('/* Decision sheet'));
    const media = desktop.slice(desktop.indexOf('@media (min-width: 1024px)'));
    const hidden = media.match(/[^{}]*\{\s*display:\s*none;?\s*\}/g) ?? [];
    for (const rule of hidden) expect(rule).not.toContain('.close');
  });

  it('has Chat and Not now for the owner while chat is on, and neither otherwise', async () => {
    const on = renderItem(state({ chat: true }), 'q-1');
    await openMore(on);
    const chat = document.querySelector('.menu a.later-chat')!;
    expect(chat.getAttribute('href')).toBe('#/chat/q-1');
    expect(text(chat)).toBe('Chat');
    const hold = document.querySelector('.menu button.later-hold')!;
    expect(text(hold)).toBe('Not now');
    expect(hold.hasAttribute('disabled')).toBe(false);
    expect(on.querySelector('[data-later]')).toBeNull();
    const off = renderItem(state({ chat: false }), 'q-1');
    expect(off.querySelector('.later')).toBeNull();
    const notOwner = renderItem(state({ chat: true, me: { label: 'Me', owner: false } }), 'q-1');
    expect(notOwner.querySelector('.later')).toBeNull();
    expect(notOwner.textContent).not.toContain('Not now');
  });

  it('says so for an unknown item and for no display', () => {
    expect(text(renderItem(state(), 'nope'))).toContain('no longer waiting');
    expect(text(renderItem(state({ display: null }), 'q-1'))).toContain('Nothing here yet.');
  });

  it('wraps every value as text only', () => {
    expect(renderItem(state(), 'q-3').outerHTML).not.toContain('<b>markup');
  });
});

describe('renderList', () => {
  it('groups rows, each opening its item, with the proposal as secondary text', () => {
    const root = renderList(state());
    const heads = [...root.querySelectorAll('.list-group .capsule')].map(text);
    expect(heads).toEqual(['Alpha', 'Beta', 'Gamma', 'Not in a lane']);
    const rows = [...root.querySelectorAll('a.list-row')];
    expect(rows.map((r) => r.getAttribute('href'))).toEqual(runOrder(exampleDisplay, null).map((id) => '#/item/' + id));
    expect(text(rows[0]!.querySelector('.row-q')!)).toBe('Should the form ask for a phone number?');
    expect(text(rows[0]!.querySelector('.row-p')!)).toBe('Recommended: No, email only.');
    expect(rows[1]!.querySelector('.row-p')).toBeNull();
  });

  it('says nothing waits for an empty list and nothing here for no display', () => {
    expect(text(renderList(state({ display: { ...exampleDisplay, items: [] } })))).toContain('Nothing waiting');
    expect(text(renderList(state({ display: null })))).toContain('Nothing here yet.');
  });
});

describe('renderRun', () => {
  const order = runOrder(exampleDisplay, null);
  const hrefOf = (root: Element, sel: string) => root.querySelector(sel)!.getAttribute('href');

  it('starts at the first card, with Next and Back as hash links', () => {
    const root = renderRun(state(), null);
    expect(text(root.querySelector('.run-count')!)).toBe(`${order.length} left`);
    expect(root.querySelector('.run-card')!.getAttribute('data-item')).toBe(order[0]);
    expect(root.querySelectorAll('.peek').length).toBe(2);
    expect(hrefOf(root, 'a.run-next')).toBe('#/run/' + order[1]);
    expect(root.querySelector('a.run-back')).toBeNull();
    expect(root.querySelector('.run-back')!.getAttribute('aria-disabled')).toBe('true');
    expect(root.querySelector('a.run-home')!.getAttribute('href')).toBe('#/');
  });

  it('shows the card named in the hash, the same on every render', () => {
    const root = renderRun(state(), order[3]!);
    expect(root.querySelector('.run-card')!.getAttribute('data-item')).toBe(order[3]);
    expect(text(root.querySelector('.run-count')!)).toBe(`${order.length} left`);
    expect(hrefOf(root, 'a.run-back')).toBe('#/run/' + order[2]);
    expect(hrefOf(root, 'a.run-next')).toBe('#/run/' + order[4]);
    const again = renderRun(state(), order[3]!);
    expect(again.querySelector('.run-card')!.getAttribute('data-item')).toBe(order[3]);
  });

  it('keeps the proposal and More about this inside the card, once', () => {
    const root = renderRun(state(), null);
    expect(root.querySelectorAll('.more-toggle').length).toBe(1);
    expect(root.querySelectorAll('.pill').length).toBe(1);
  });

  it("ends with the end of the run, the count still waiting, the list and home; Back returns to the last card", () => {
    const last = order[order.length - 1]!;
    const root = renderRun(state(), last);
    expect(hrefOf(root, 'a.run-next')).toBe('#/run/' + encodeURIComponent('#end'));
    const end = renderRun(state(), '#end');
    expect(text(end)).toContain("That's the end of the run.");
    expect(end.querySelector('a[href="#/"]')).not.toBeNull();
    expect(end.querySelector('.run-card')).toBeNull();
    expect(hrefOf(end, 'a.run-back')).toBe('#/run/' + last);
  });

  it('runs one group only, with the group in the hash', () => {
    const root = renderRun(state(), 'beta');
    expect(text(root.querySelector('.run-count')!)).toBe('2 left');
    expect(root.querySelector('.run-card')!.getAttribute('data-item')).toBe('q-3');
    expect(hrefOf(root, 'a.run-next')).toBe('#/run/beta/q-4');
    const second = renderRun(state(), 'beta', 'q-4');
    expect(second.querySelector('.run-card')!.getAttribute('data-item')).toBe('q-4');
    expect(hrefOf(second, 'a.run-back')).toBe('#/run/beta/q-3');
    expect(hrefOf(second, 'a.run-next')).toBe('#/run/beta/' + encodeURIComponent('#end'));
  });

  it('falls back to the first card when the named item has gone', () => {
    expect(renderRun(state(), 'gone-id').querySelector('.run-card')!.getAttribute('data-item')).toBe(order[0]);
    expect(renderRun(state(), 'beta', 'gone').querySelector('.run-card')!.getAttribute('data-item')).toBe('q-3');
  });

  it('shows the end for an unknown group, without a count', () => {
    const root = renderRun(state(), 'zzz', 'q-1');
    expect(text(root)).toContain("That's the end of the run.");
    expect(root.querySelector('.run-count')).toBeNull();
  });

  it('says nothing here yet without a display', () => {
    expect(text(renderRun(state({ display: null }), null))).toContain('Nothing here yet.');
  });
});

describe('the shell keeps the place', () => {
  const fetcher = (display: unknown) => async (url: string) => ({
    ok: true,
    status: 200,
    json: async () => (url === '/api/state' ? state({ display }) : {}),
  });
  beforeEach(() => {
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
  });
  const app = () => document.getElementById('app')!;

  it('a redraw after Next stays on card 2', async () => {
    location.hash = '#/run/' + order2();
    let display = exampleDisplay;
    const handle = await load(async (url) => fetcher(display)(url));
    expect(app().querySelector('.run-card')!.getAttribute('data-item')).toBe(order2());
    display = { ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-02T11:45:00Z' } };
    await handle.refresh();
    expect(app().querySelector('.run-card')!.getAttribute('data-item')).toBe(order2());
  });

  it('an open More about this stays open across a redraw, and a closed one stays closed', async () => {
    location.hash = '#/item/q-1';
    let display = exampleDisplay;
    const handle = await load(async (url) => fetcher(display)(url));
    (app().querySelector('.more-toggle') as HTMLElement).click();
    display = { ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-02T11:45:00Z' } };
    await handle.refresh();
    expect(app().querySelector('.sheet')!.classList.contains('expanded')).toBe(true);
    expect(app().querySelector('.more-toggle')!.getAttribute('aria-expanded')).toBe('true');
    (app().querySelector('.more-toggle') as HTMLElement).click();
    display = { ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-02T11:50:00Z' } };
    await handle.refresh();
    expect(app().querySelector('.sheet')!.classList.contains('expanded')).toBe(false);
  });

  it('does not redraw when the fetched state is unchanged', async () => {
    location.hash = '#/item/q-1';
    const handle = await load(async (url) => fetcher(exampleDisplay)(url));
    const before = app().firstElementChild;
    await handle.refresh();
    expect(app().firstElementChild).toBe(before);
  });
});

function order2() {
  return runOrder(exampleDisplay, null)[1]!;
}

describe('the status line on the item sheet and the run', () => {
  const NOW = new Date('2026-12-02T12:00:00Z');
  it('shows the stale line once on the item sheet when old, and nothing when fresh', () => {
    const fresh = renderItem(state({ display: { ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-02T11:30:00Z' } } }), 'q-1', NOW);
    expect(fresh.querySelectorAll('.status').length).toBe(0);
    const old = renderItem(state({ receivedAt: '2026-12-02T08:00:00Z' }), 'q-1', NOW);
    expect(old.querySelectorAll('.status').length).toBe(1);
    expect(text(old.querySelector('.status')!)).toBe('Last brought up to date 4 hours ago');
  });
  it('shows it once on a run card, in stale style when old', () => {
    const root = renderRun(state({ receivedAt: '2026-12-02T08:00:00Z' }), null, 'q-1', NOW);
    expect(root.querySelectorAll('.status').length).toBe(1);
    expect(text(root.querySelector('.status')!)).toBe('Last brought up to date 4 hours ago');
    expect(root.querySelector('.status.stale')).not.toBeNull();
  });
});

describe('holds on the card', () => {
  const fakeAct = (result: unknown = { ok: true }) => {
    const calls: string[] = [];
    const act = {
      hold: async (id: string) => (calls.push('hold ' + id), result),
      lift: async (id: string) => (calls.push('lift ' + id), result),
      send: async () => ({ ok: true }),
    };
    return { act: act as never, calls };
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('holds from the sheet and stays; lifts from a held card', async () => {
    location.hash = '#/item/q-1';
    const a = fakeAct();
    const root = renderItem(state({ chat: true }), 'q-1', new Date(), a.act);
    await openMore(root);
    (document.querySelector('.menu button.later-hold') as HTMLButtonElement).click();
    await tick();
    expect(a.calls).toEqual(['hold q-1']);
    expect(location.hash).toBe('#/item/q-1');
    const b = fakeAct();
    const held = renderItem(state({ chat: true, holds: ['q-1'] }), 'q-1', new Date(), b.act);
    expect(text(held.querySelector('button.later-lift')!)).toBe('Bring back');
    expect(text(held.querySelector('.held-tag')!)).toBe('Not now');
    (held.querySelector('button.later-lift') as HTMLButtonElement).click();
    await tick();
    expect(b.calls).toEqual(['lift q-1']);
    await openMore(held);
    expect(document.querySelector('.menu button.later-hold')).toBeNull();
  });

  it('in a run, Not now holds and moves to the card that came next', async () => {
    const order = runOrder(exampleDisplay, null);
    location.hash = '#/run/' + encodeURIComponent(order[0]!);
    const a = fakeAct();
    const root = renderRun(state({ chat: true }), null, order[0]!, new Date(), a.act);
    await openMore(root);
    (document.querySelector('.menu button.later-hold') as HTMLButtonElement).click();
    await tick();
    expect(a.calls).toEqual(['hold ' + order[0]]);
    expect(location.hash).toBe('#/run/' + encodeURIComponent(order[1]!));
  });

  it('shows a failed hold plainly and keeps the card', async () => {
    location.hash = '#/item/q-1';
    const a = fakeAct({ ok: false, reason: 'failed' });
    const root = renderItem(state({ chat: true }), 'q-1', new Date(), a.act);
    await openMore(root);
    const btn = document.querySelector('.menu button.later-hold') as HTMLButtonElement;
    btn.click();
    await tick();
    expect(text(root.querySelector('[role=alert]')!)).toBe("Couldn't reach the dashboard. Try again.");
    expect(location.hash).toBe('#/item/q-1');
    expect(btn.disabled).toBe(false);
    const again = renderItem(state({ chat: true }), 'q-1', new Date(), a.act);
    expect(text(again.querySelector('p.write-failed')!)).toContain("Couldn't reach");
  });
});
