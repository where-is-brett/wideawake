// @vitest-environment happy-dom
import { exampleDisplay } from '../../format/example-display.ts';
import { renderGroup } from '../public/app/view-group.js';
import { renderHome } from '../public/app/view-home.js';
import { itemModel, chatModel, fieldRows } from '../public/app/model.js';

const NOW = new Date(2026, 11, 3, 15, 0, 0);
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
const withGroup = (waitsOn: string) => ({
  ...exampleDisplay,
  groups: exampleDisplay.groups.map((g) => (g.id === 'beta' ? { ...g, waitsOn } : g)),
});
const withAsked = (asked: string) => ({
  ...exampleDisplay,
  items: exampleDisplay.items.map((i) => ({
    ...i,
    fields: i.fields.map((f) => (f.name === 'asked' ? { ...f, text: asked } : f)),
  })),
});
const askedRow = (d: unknown) => itemModel(d as typeof exampleDisplay, 'q-6')!.more.find((r) => r.label === 'Asked')!.text;

describe('page fixes: the lines', () => {
  it.each(['', '  ', 'Nothing', ' nothing '])('waits-on is left out for %j', (w) => {
    expect(renderGroup(state({ display: withGroup(w) }), 'beta').querySelector('.waits-on')).toBeNull();
  });

  it('waits-on is kept for a real answer', () => {
    const root = renderGroup(state({ display: withGroup('An answer') }), 'beta');
    expect(text(root.querySelector('.waits-on')!)).toBe('Waits on An answer');
  });

  it('an empty group says so, and a group with news or items does not', () => {
    const empty = { ...exampleDisplay, items: exampleDisplay.items.filter((i) => i.group !== 'gamma') };
    const root = renderGroup(state({ display: empty }), 'gamma');
    expect(text(root.querySelector('.group-empty')!)).toBe('Nothing waits on you here, and nothing new.');
    expect(renderGroup(state(), 'alpha').querySelector('.group-empty')).toBeNull();
    expect(renderGroup(state(), 'gamma').querySelector('.group-empty')).toBeNull();
    const noNews = { ...exampleDisplay, groups: exampleDisplay.groups.map((g) => (g.id === 'alpha' ? { ...g, news: [] } : g)) };
    expect(renderGroup(state({ display: noNews }), 'alpha').querySelector('.group-empty')).toBeNull();
  });

  it('the home tiles say when there is nothing', () => {
    const none = renderHome(state({ previousVisit: '2027-01-01T00:00:00Z', display: { ...exampleDisplay, usage: null } }), NOW);
    const decided = none.querySelector('a.entry[href="#/decided"]')!;
    expect(text(decided.querySelector('.entry-quiet')!)).toBe('Nothing new');
    expect(decided.querySelector('.entry-note')).toBeNull();
    expect(text(none.querySelector('a.entry[href="#/tokens"] .entry-quiet')!)).toBe('No figures yet');
    const withAllowance = { ...exampleDisplay, usage: { ...exampleDisplay.usage!, allowance: { usedPercent: 42, at: '2026-12-02T08:00:00Z' } } };
    const tokens = renderHome(state({ display: withAllowance }), NOW).querySelector('a.entry[href="#/tokens"]')!;
    expect(tokens.querySelector('.entry-quiet')).toBeNull();
    expect(text(tokens)).toContain('42%');
  });

  it("a More row's date becomes the page's day form", () => {
    expect(askedRow(exampleDisplay)).toBe('Asked on 28 Nov 2026');
    for (const kept of ['Asked on 2026-13-45', 'Asked on 2026-11-28x', 'Asked on x2026-11-28']) {
      expect(askedRow(withAsked(kept))).toBe(kept);
    }
    const item = exampleDisplay.items.find((i) => i.id === 'q-6')!;
    expect(fieldRows(item).find((r) => r.label === 'Asked')!.text).toBe('Asked on 2026-11-28');
  });

  it('the chat meta is the time only', () => {
    const at = new Date(2026, 11, 2, 11, 0, 0).toISOString();
    const chats = { 'q-1': { settledAt: null, messages: [{ id: 'm-1', item: 'q-1', from: 'lead', text: 'a reply', at, pickedUpAt: null }] } };
    const m = chatModel(state({ chats, chat: true }), 'q-1', NOW)!;
    const metas = m.entries.flatMap((e) => (e.mine === false ? [e.meta] : []));
    expect(metas.length).toBe(1);
    for (const meta of metas) expect(meta.toLowerCase()).not.toContain('coordinator');
    expect(metas).toEqual(['2 Dec 2026, 11:00']);
  });
});
