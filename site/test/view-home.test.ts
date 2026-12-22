// @vitest-environment happy-dom
import { exampleDisplay } from '../../format/example-display.ts';
import { renderHome } from '../public/app/view-home.js';

const NOW = new Date('2026-12-02T12:00:00Z');
const state = (over = {}) => ({
  me: { label: 'Me', owner: true },
  chat: false,
  display: { ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-02T11:30:00Z' } },
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
  ...over,
});
const quiet = () => ({ ...exampleDisplay, items: [] });
const text = (n: Element) => n.textContent ?? '';

describe('renderHome', () => {
  it('shows the count and a Start link to the run', () => {
    const root = renderHome(state(), NOW);
    expect(text(root.querySelector('.hero-count')!)).toBe('8 decisions');
    expect(root.querySelector('a.start')!.getAttribute('href')).toBe('#/run');
  });

  it('says "most blocking first" once, under the count', () => {
    const root = renderHome(state(), NOW);
    const subs = root.querySelectorAll('.hero-sub');
    expect(subs.length).toBe(1);
    expect(text(subs[0]!)).toBe('most blocking first');
    expect(subs[0]!.previousElementSibling!.classList.contains('hero-count')).toBe(true);
    expect(text(renderHome(state({ display: quiet() }), NOW))).not.toContain('most blocking first');
  });

  it('words each needs-card count with its unit', () => {
    const root = renderHome(state(), NOW);
    const counts = Object.fromEntries(
      [...root.querySelectorAll('.needs a.group-card')].map((c) => [c.getAttribute('data-group'), text(c.querySelector('.group-count')!)]),
    );
    for (const g of Object.values(counts)) expect(g).toMatch(/^\d+ decisions?$/);
    const n = exampleDisplay.items.filter((i) => i.group === 'alpha').length;
    expect(counts.alpha).toBe(n === 1 ? '1 decision' : n + ' decisions');
    const one = { ...exampleDisplay, items: exampleDisplay.items.slice(0, 1) };
    const c = renderHome(state({ display: one }), NOW).querySelector('.group-count')!;
    expect(text(c)).toBe('1 decision');
  });

  it('draws every group as a lane with a track, and names the stages once in a header row', () => {
    const root = renderHome(state(), NOW);
    const heads = root.querySelectorAll('.lane-head');
    expect(heads.length).toBe(1);
    expect(heads[0]!.getAttribute('aria-hidden')).toBe('true');
    expect([...heads[0]!.querySelectorAll('li')].map(text)).toEqual(['Idea', 'Plan', 'Build', 'Ship']);
    expect(root.classList.contains('shared-stages')).toBe(true);
    expect(root.querySelector('.needs .lane-head')).not.toBeNull();
    for (const l of root.querySelectorAll('.needs a.group-card[data-group="alpha"]')) expect(l.querySelectorAll('.track .stage').length).toBe(4);
    // one group moving without items: it is a lane too, and the header sits in the leading section
    const mixed = { ...exampleDisplay, items: exampleDisplay.items.filter((i) => i.group !== 'gamma') };
    const m = renderHome(state({ display: mixed }), NOW);
    const lanes = [...m.querySelectorAll('.moving a.group-row')];
    expect(lanes.map((l) => l.getAttribute('data-group'))).toEqual(['gamma']);
    for (const l of lanes) expect(l.querySelectorAll('.track .stage').length).toBe(4);
    expect(m.querySelectorAll('.lane-head').length).toBe(1);
    const q = renderHome(state({ display: quiet() }), NOW);
    expect(q.querySelectorAll('.lane-head').length).toBe(1);
    expect(q.querySelector('.moving .lane-head')).not.toBeNull();
  });

  it('puts no header row (and keeps stage names in each lane) when the groups have different stages', () => {
    const display = {
      ...exampleDisplay,
      groups: exampleDisplay.groups.map((g, i) => (i === 0 ? { ...g, track: { stages: ['A', 'B'], current: 0 } } : g)),
    };
    const root = renderHome(state({ display }), NOW);
    expect(root.querySelector('.lane-head')).toBeNull();
    expect(root.classList.contains('shared-stages')).toBe(false);
  });

  it('says "1 decision" for one', () => {
    const display = { ...exampleDisplay, items: exampleDisplay.items.slice(0, 1) };
    expect(text(renderHome(state({ display }), NOW).querySelector('.hero-count')!)).toBe('1 decision');
  });

  it('draws one Needs you card per group with items, linking to the group', () => {
    const root = renderHome(state(), NOW);
    const cards = [...root.querySelectorAll('.needs a.group-card')];
    expect(cards.map((c) => c.getAttribute('data-group'))).toEqual(['alpha', 'beta', 'gamma', '#loose']);
    expect(cards[0]!.getAttribute('href')).toBe('#/group/alpha');
    expect(text(cards[0]!)).toContain('Building the intake form');
    expect(cards[0]!.querySelectorAll('.stage').length).toBe(4);
    expect(cards[0]!.querySelectorAll('.stage[aria-current="step"]').length).toBe(1);
    expect(text(cards[0]!.querySelector('.stage[aria-current="step"]')!)).toBe('Build');
  });

  it('names the loose group from the vocabulary', () => {
    const root = renderHome(state(), NOW);
    const loose = root.querySelector('a.group-card[data-group="#loose"]')!;
    expect(text(loose)).toContain('Not in a lane');
    expect(loose.querySelectorAll('.stage').length).toBe(0);
  });

  it('puts a dot on exactly the groups with news after the previous visit', () => {
    const dots = (prev: string | null) =>
      [...renderHome(state({ previousVisit: prev }), NOW).querySelectorAll('.group-card')]
        .filter((c) => c.querySelector('.dot'))
        .map((c) => c.getAttribute('data-group'));
    expect(dots('2026-11-30T08:00:00Z')).toEqual(['alpha', 'beta']);
    expect(dots('2026-12-02T08:00:00Z')).toEqual([]);
  });

  it('renders the quiet variant for zero items, with Moving without you first', () => {
    const root = renderHome(state({ display: quiet() }), NOW);
    expect(root.querySelector('.hero.quiet')).not.toBeNull();
    expect(text(root.querySelector('.hero')!)).toContain('Nothing waiting');
    expect(root.querySelector('a.start')).toBeNull();
    expect(root.querySelector('.needs')).toBeNull();
    const rows = [...root.querySelectorAll('.moving a.group-row')];
    expect(rows.map((r) => r.getAttribute('data-group'))).toEqual(['alpha', 'beta', 'gamma']);
    expect(text(root)).toContain('Moving without you');
    expect(text(root)).not.toContain('Areas');
  });

  it('draws a ring per moving group: stage + 1 of the count, empty for -1', () => {
    const root = renderHome(state({ display: quiet() }), NOW);
    const ring = (id: string) => root.querySelector(`a.group-row[data-group="${id}"] .ring`)!.getAttribute('data-ring');
    expect(ring('alpha')).toBe('3/4');
    expect(ring('beta')).toBe('1/4');
    expect(ring('gamma')).toBe('0/4');
  });

  it('shows one status line only when stale: stale wording and style at 3 hours, with no build; nothing when fresh', () => {
    const old = renderHome(state({ receivedAt: '2026-12-02T09:00:00Z' }), NOW);
    expect(old.querySelectorAll('.status').length).toBe(1);
    expect(text(old.querySelector('.status')!)).toBe('Last brought up to date 3 hours ago');
    expect(old.querySelector('.status')!.classList.contains('stale')).toBe(true);
    expect(text(old)).not.toContain('abc1234');
    const fresh = renderHome(state(), NOW);
    expect(fresh.querySelectorAll('.status').length).toBe(0);
    expect(fresh.querySelector('.stale')).toBeNull();
    expect(text(fresh)).not.toContain('up to date');
    expect(text(fresh)).not.toContain('abc1234');
  });

  it('puts the stale line right after the header', () => {
    const root = renderHome(state({ receivedAt: '2026-12-02T09:00:00Z' }), NOW);
    expect(root.children[0]!.classList.contains('home-head')).toBe(true);
    expect(root.children[1]!.classList.contains('status')).toBe(true);
  });

  it('links Decided for you with the new count, and Tokens with the allowance when there is one', () => {
    const root = renderHome(state(), NOW);
    const decided = root.querySelector('a.entry[href="#/decided"]')!;
    expect(text(decided)).toContain('Decided for you');
    expect(decided.querySelector('.entry-note')!.textContent).toBe('2 new');
    const tokens = root.querySelector('a.entry[href="#/tokens"]')!;
    expect(text(tokens)).toContain('Tokens');
    const withAllowance = { ...exampleDisplay, usage: { ...exampleDisplay.usage!, allowance: { usedPercent: 42, at: '2026-12-02T08:00:00Z' } } };
    const shown = renderHome(state({ display: withAllowance }), NOW).querySelector('a.entry[href="#/tokens"]')!;
    expect(text(shown)).toContain('42%');
    expect(root.querySelector('a.entry[href="#/tokens"] .entry-note')).toBeNull();
  });

  it('lays out the desktop stack: first decision, no link, at most three cards', () => {
    const root = renderHome(state(), NOW);
    expect(root.querySelector('.stack a')).toBeNull();
    expect(text(root.querySelector('.stack .stack-card.first')!)).toContain('Should the form ask for a phone number?');
    expect(root.querySelectorAll('.stack .stack-card').length).toBe(3);
  });

  it('says Nothing here yet for a null display', () => {
    const root = renderHome(state({ display: null }), NOW);
    expect(text(root)).toContain('Nothing here yet.');
  });

  it('never prints undefined or null', () => {
    for (const s of [
      state(),
      state({ display: quiet() }),
      state({ display: null }),
      state({ receivedAt: null, previousVisit: '2026-12-01T00:00:00Z' }),
      state({ display: { ...exampleDisplay, usage: null } }),
    ]) {
      const t = text(renderHome(s, NOW));
      expect(t).not.toMatch(/undefined|null|NaN/);
    }
  });

  it('draws display words as text', () => {
    const display = {
      ...exampleDisplay,
      groups: exampleDisplay.groups.map((g) => (g.id === 'alpha' ? { ...g, name: '<b>x</b>', working: '<i>y</i>' } : g)),
    };
    const root = renderHome(state({ display }), NOW);
    expect(root.querySelectorAll('b, i').length).toBe(0);
    expect(text(root)).toContain('<b>x</b>');
  });
});
