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
const text = (n: Element) => n.textContent ?? '';

describe('home counts', () => {
  it('the count becomes a link to the list', () => {
    const root = renderHome(state(), NOW);
    const c = root.querySelector('a.hero-count')!;
    expect(c.getAttribute('href')).toBe('#/list');
    expect(text(c)).toBe('8 decisions');
    expect(root.querySelector('.hero-sub')!.previousElementSibling).toBe(c);
  });

  it('counts say the held part', () => {
    const root = renderHome(state({ chat: true, holds: ['q-1', 'q-2'] }), NOW);
    expect(text(root.querySelector('.hero-count')!)).toBe('6 decisions');
    expect(text(root.querySelector('.hero-held')!)).toBe('2 not now');
    const own = (id: string) => exampleDisplay.items.filter((i) => i.group === id);
    const card = [...root.querySelectorAll('.needs a.group-card')].find((c) => {
      const g = c.getAttribute('data-group');
      return g !== null && own(g).some((i) => i.id === 'q-1') && own(g).some((i) => i.id === 'q-2');
    });
    expect(card).toBeTruthy();
    const n = own(card!.getAttribute('data-group')!).length;
    expect(text(card!.querySelector('.group-count')!)).toBe(`${n - 2} decision · 2 not now`);
    const off = renderHome(state({ chat: false, holds: ['q-1', 'q-2'] }), NOW);
    expect(text(off)).not.toContain('not now');
  });
});
