// @vitest-environment happy-dom
import { h } from '../public/app/h.js';
import { exampleDisplay } from '../../format/example-display.ts';
import { renderGroup } from '../public/app/view-group.js';
import { renderList } from '../public/app/view-list.js';
import { renderDecided } from '../public/app/view-decided.js';
import { renderTokens } from '../public/app/view-tokens.js';
import { formatCount, LOOSE_ID } from '../public/app/model.js';
import { load } from '../public/app/router.js';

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
const usage = (over: Record<string, unknown> = {}) => ({ ...exampleDisplay.usage!, ...over });
const withUsage = (u: unknown) => state({ display: { ...exampleDisplay, usage: u } });

describe('renderGroup', () => {
  it('lists only its own items, with the track, working and waitsOn, and a run link', () => {
    const root = renderGroup(state(), 'alpha');
    const rows = [...root.querySelectorAll('[data-item]')].map((r) => r.getAttribute('data-item'));
    expect(rows).toEqual(['q-1', 'q-2', 'q-7']);
    expect(text(root)).toContain('Alpha');
    expect(text(root)).toContain('Building the intake form');
    expect(root.querySelector('.waits-on')).toBeNull();
    expect(root.querySelectorAll('.track .stage').length).toBe(4);
    expect(root.querySelector('a.run-start')!.getAttribute('href')).toBe('#/run/alpha');
    expect(text(root.querySelector('a.run-start')!)).toBe('Start a run of these');
  });

  it('lists news newest first and marks the new ones', () => {
    const root = renderGroup(state({ previousVisit: '2026-12-01T08:00:00Z' }), 'alpha');
    const news = [...root.querySelectorAll('.news-line')];
    expect(news.map((n) => text(n))).toEqual([expect.stringContaining('Form layout agreed'), expect.stringContaining('First draft of the copy')]);
    expect(news[0]!.querySelector('.dot')).not.toBeNull();
    expect(news[1]!.querySelector('.dot')).toBeNull();
  });

  it('the loose group has its own route id, the vocab name and a run link with the encoded id', () => {
    const root = renderGroup(state(), LOOSE_ID);
    expect(text(root)).toContain('Not in a lane');
    expect([...root.querySelectorAll('[data-item]')].map((r) => r.getAttribute('data-item'))).toEqual(['q-8']);
    expect(root.querySelector('a.run-start')!.getAttribute('href')).toBe('#/run/' + encodeURIComponent(LOOSE_ID));
  });

  it('a group with no items and no news has no run link and no error', () => {
    const display = { ...exampleDisplay, groups: [...exampleDisplay.groups, { ...exampleDisplay.groups[2]!, id: 'delta', name: 'Delta', working: '', waitsOn: '' }] };
    const root = renderGroup(state({ display }), 'delta');
    expect(text(root)).toContain('Delta');
    expect(root.querySelector('a.run-start')).toBeNull();
    expect(text(root)).not.toMatch(/undefined|null/);
  });

  it('an unknown group, and no display, say so plainly', () => {
    expect(text(renderGroup(state(), 'nope'))).toContain('Nothing here');
    expect(text(renderGroup(state({ display: null }), 'alpha'))).toContain('Nothing here yet.');
  });

  it('draws markup in names as text', () => {
    const display = { ...exampleDisplay, groups: exampleDisplay.groups.map((g) => (g.id === 'alpha' ? { ...g, name: '<b>A</b>' } : g)) };
    const root = renderGroup(state({ display }), 'alpha');
    expect(root.querySelector('b')).toBeNull();
    expect(text(root)).toContain('<b>A</b>');
  });
});

describe('renderDecided', () => {
  it('lists newest first with the date, and marks rows dated after the last visit', () => {
    const root = renderDecided(state({ previousVisit: '2026-11-28T10:00:00Z' }));
    const rows = [...root.querySelectorAll('.decided-row')];
    expect(rows.map((r) => text(r.querySelector('.decided-text')!))).toEqual(['The form is a single page.', 'Weekly check-in on Mondays.']);
    expect(text(rows[0]!.querySelector('.decided-day')!)).toBe('29 Nov 2026');
    expect(rows[0]!.classList.contains('is-new')).toBe(true);
    expect(rows[1]!.classList.contains('is-new')).toBe(false);
    expect(text(root.querySelector('.decided-new')!)).toBe('1 new');
  });

  it('a row opens nothing while chat is off', () => {
    const root = renderDecided(state());
    expect(root.querySelectorAll('.decided-row a, a.decided-row').length).toBe(0);
  });

  it('says so when nothing was decided', () => {
    expect(text(renderDecided(state({ display: { ...exampleDisplay, decided: [] } })))).toContain('Nothing decided yet.');
  });
});

describe('formatCount', () => {
  it('writes 1.2M, 340k and 900', () => {
    expect(formatCount(1_200_000)).toBe('1.2M');
    expect(formatCount(340_000)).toBe('340k');
    expect(formatCount(900)).toBe('900');
    expect(formatCount(0)).toBe('0');
    expect(formatCount(999_999)).toBe('1M');
    expect(formatCount(1_000_000)).toBe('1M');
  });
});

describe('renderTokens', () => {
  it('shows "Allowance unavailable" when the allowance is null', () => {
    expect(text(renderTokens(state()))).toContain('Allowance unavailable');
  });

  it('shows "42% of the week" when it is 42', () => {
    const root = renderTokens(withUsage(usage({ allowance: { usedPercent: 42, at: '2026-12-02T09:00:00Z' } })));
    expect(text(root)).toContain('42% of the week');
    expect(text(root)).not.toContain('Allowance unavailable');
  });

  it('says "No figures yet." when usage is null', () => {
    const root = renderTokens(state({ display: { ...exampleDisplay, usage: null } }));
    expect(text(root)).toContain('No figures yet.');
    expect(root.querySelector('.bars')).toBeNull();
  });

  it('draws a stacked bar per model with formatted numbers, and output by day Monday first', () => {
    const root = renderTokens(withUsage(usage({
      byModel: [{ label: 'model-a', input: 900, cachedRead: 340_000, cacheWrite: 0, output: 1_200_000 }],
    })));
    const row = root.querySelector('[data-model="model-a"]')!;
    expect(row.querySelectorAll('.seg').length).toBe(3);
    expect(text(row)).toContain('900');
    expect(text(row)).toContain('340k');
    expect(text(row)).toContain('1.2M');
    const days = [...root.querySelectorAll('.day')];
    expect(days.length).toBe(7);
    expect(days.map((d) => text(d.querySelector('.day-name')!))).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(days[0]!.getAttribute('data-output')).toBe('300');
    expect(days[1]!.getAttribute('data-output')).toBe('180');
  });

  it('lists by where the work ran and shows no money', () => {
    const root = renderTokens(state());
    expect(text(root.querySelector('[data-place="place-one"]')!)).toContain('480');
    expect(text(root)).not.toMatch(/[$£€]|\bcost\b|\bprice\b/i);
  });
});

describe('the staleness line appears without a state change', () => {
  const app = () => document.getElementById('app')!;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    location.hash = '#/';
  });
  afterEach(() => vi.useRealTimers());

  it('redraws an unchanged state when the line starts to show', async () => {
    const display = { ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-02T10:00:00Z' } };
    const fetcher = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? state({ display, receivedAt: '2026-12-02T10:00:00Z' }) : {}) });
    vi.setSystemTime(new Date('2026-12-02T11:50:00Z'));
    const handle = await load(fetcher);
    expect(app().querySelector('.stale')).toBeNull();
    vi.setSystemTime(new Date('2026-12-02T12:10:00Z'));
    await handle.refresh();
    expect(text(app().querySelector('.stale')!)).toContain('Last brought up to date');
  });
});

describe('held rows', () => {
  it('the list and group page put a held row last in its group, marked Not now', () => {
    const st = state({ chat: true, holds: ['q-1'] });
    for (const root of [renderList(st), renderGroup(st, 'alpha')]) {
      const rows = [...root.querySelectorAll('[data-group="alpha"] [data-item], [data-item]')].filter((r) => ['q-1', 'q-2', 'q-7'].includes(r.getAttribute('data-item')!));
      expect(rows.map((r) => r.getAttribute('data-item'))).toEqual(['q-2', 'q-7', 'q-1']);
      expect(rows[2]!.getAttribute('data-held')).toBe('true');
      expect(text(rows[2]!.querySelector('.held-tag')!)).toBe('Not now');
      expect(rows[0]!.hasAttribute('data-held')).toBe(false);
      expect(root.querySelectorAll('.held-tag').length).toBe(1);
    }
    const off = state({ chat: false, holds: ['q-1'] });
    expect(renderList(off).querySelector('.held-tag')).toBeNull();
    expect(renderGroup(off, 'alpha').querySelector('[data-held]')).toBeNull();
  });

  it('shows Reply for you on a row whose chat has a reply waiting', () => {
    const m = (from: string) => ({ id: 'm', item: 'q-2', from, text: 't', at: '2026-12-02T10:00:00Z', pickedUpAt: null });
    const st = state({ chat: true, chats: { 'q-2': { settledAt: null, messages: [m('Me'), m('Lead')] } } });
    const tag = renderList(st).querySelector('[data-item="q-2"] .reply-tag')!;
    expect(text(tag)).toBe('Reply for you');
    expect(renderList(state({ chat: true })).querySelector('.reply-tag')).toBeNull();
  });
});
