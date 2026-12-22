// @vitest-environment happy-dom
// The Plan entry on Home and the screen at #/plan, drawn only from the display's plan, with existing classes only.
import { readFileSync } from 'node:fs';
import { h } from '../public/app/h.js';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { renderHome } from '../public/app/view-home.js';
import { renderList } from '../public/app/view-list.js';
import { renderGroup } from '../public/app/view-group.js';
import { load, route } from '../public/app/router.js';
import { planOf, planEntry, renderPlan, planWidth } from '../public/app/view-plan.js';

const NOW = new Date(2026, 11, 3, 15, 0, 0);

// A made-up plan, in the display's shape.
const PLAN = {
  now: { id: 'first-cup', title: 'A customer orders one cup', done: 3, total: 5 },
  next: [
    { id: 'card-payments', title: 'Paying by card' },
    { id: 'pre-orders', title: 'Orders the day before' },
  ],
  later: ['A loyalty card', 'A second stand'],
};

const withPlan = (plan: unknown) => ({ ...structuredClone(exampleDisplayV2), plan }) as Record<string, unknown>;
const withoutPlan = () => structuredClone(exampleDisplayV2) as unknown as Record<string, unknown>;
const state = (display: unknown) => ({
  me: { label: 'Me', owner: true },
  chat: false,
  display,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
});
const S = (display: unknown) => state(display) as never;
const text = (n: Element | null | undefined) => n?.textContent ?? '';
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const app = () => document.getElementById('app')!;

beforeEach(() => {
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});

describe("Home's Plan entry", () => {
  const home = (display: unknown) => renderHome(S(display), NOW);
  const entry = (display: unknown) => home(display).querySelector('a[href="#/plan"]');

  it('shows "3 of 5" in the note for a counted now', () => {
    const e = entry(withPlan(PLAN))!;
    expect(e.matches('a.card.entry.plan-entry')).toBe(true);
    expect(text(e.querySelector('.entry-label'))).toBe('Plan');
    expect(text(e.querySelector('.entry-note'))).toBe('3 of 5');
    expect(e.querySelector('.entry-quiet')).toBeNull();
  });

  it('says "Not counted yet" when the total is 0', () => {
    const e = entry(withPlan({ ...PLAN, now: { ...PLAN.now, done: 0, total: 0 } }))!;
    expect(text(e.querySelector('.entry-quiet'))).toBe('Not counted yet');
    expect(e.querySelector('.entry-note')).toBeNull();
  });

  it('says "Nothing now" when now is null', () => {
    const e = entry(withPlan({ ...PLAN, now: null }))!;
    expect(text(e.querySelector('.entry-quiet'))).toBe('Nothing now');
    expect(e.querySelector('.entry-note')).toBeNull();
  });

  it('counts as the screen does when done is over the total', () => {
    const block = { ...PLAN, now: { id: 'x', title: 'Y', done: 7, total: 5 } };
    const e = entry(withPlan(block))!;
    expect(text(e.querySelector('.entry-note'))).toBe('5 of 5');
    expect(text(renderPlan(S(withPlan(block))).querySelector('p.plan-count'))).toBe('5 of 5 done');
  });

  it('is not drawn with no block', () => {
    expect(entry(withoutPlan())).toBeNull();
  });

  it('is not drawn when the plan is null', () => {
    expect(entry(withPlan(null))).toBeNull();
  });

  it('is not drawn when the plan is an array', () => {
    expect(entry(withPlan([]))).toBeNull();
  });

  it('comes after the decided, tokens and slot entries', () => {
    const slotEntry = h('a', { class: 'card entry', href: '#/slot-one' }, 'Slot');
    const root = renderHome(S(withPlan(PLAN)), NOW, [slotEntry]);
    const hrefs = [...root.querySelectorAll('.entries > *')].map((n) => n.getAttribute('href'));
    expect(hrefs).toEqual(['#/decided', '#/tokens', '#/slot-one', '#/plan']);
  });
});

describe('planOf and planEntry', () => {
  it('planOf gives the block when it is an object, else null', () => {
    expect(planOf(S(withPlan(PLAN)))).toEqual(PLAN);
    expect(planOf(S(withoutPlan()))).toBeNull();
    expect(planOf(S(withPlan(null)))).toBeNull();
    expect(planOf(S(withPlan([])))).toBeNull();
    expect(planOf(S(null))).toBeNull();
  });

  it('planEntry is null exactly when planOf is', () => {
    expect(planEntry(S(withoutPlan()))).toBeNull();
    expect(planEntry(S(withPlan([])))).toBeNull();
    expect(planEntry(S(withPlan(PLAN)))?.getAttribute('href')).toBe('#/plan');
  });
});

describe('the Plan screen', () => {
  const screen = (display: unknown) => renderPlan(S(display)) as HTMLElement;
  const forms: Array<[string, unknown]> = [
    ['full', withPlan(PLAN)],
    ['not counted', withPlan({ ...PLAN, now: { ...PLAN.now, done: 0, total: 0 } })],
    ['nothing now', withPlan({ ...PLAN, now: null })],
    ['no next or later', withPlan({ ...PLAN, next: [], later: [] })],
    ['no plan', withoutPlan()],
    ['no display', null],
  ];

  it('draws the full block', () => {
    const root = screen(withPlan(PLAN));
    expect(root.matches('div.group-page[data-screen="plan"]')).toBe(true);
    const back = root.firstElementChild!;
    expect(back.matches('a.back[href="#/"]')).toBe(true);
    expect(text(back)).toBe('Home');
    expect(text(root.querySelector('header.list-head.page-head > h1.list-title'))).toBe('Plan');

    const now = root.querySelector('section.card.plan-now')!;
    expect(text(now.querySelector('h2.panel-title'))).toBe('Now');
    expect(text(now.querySelector('p.working-line.plan-now-title'))).toBe('A customer orders one cup');
    const bar = now.querySelector('div.bar-track[role="progressbar"]')!;
    expect(bar.getAttribute('aria-label')).toBe('Progress');
    expect(bar.getAttribute('aria-valuemin')).toBe('0');
    expect(bar.getAttribute('aria-valuemax')).toBe('5');
    expect(bar.getAttribute('aria-valuenow')).toBe('3');
    expect(bar.querySelector('span.bar-fill.w-60')).not.toBeNull();
    expect(text(now.querySelector('p.muted.plan-count'))).toBe('3 of 5 done');

    const next = root.querySelector('section.plan-next')!;
    expect(text(next.querySelector('h2.section-title'))).toBe('Next');
    const nextRows = [...next.querySelectorAll('div.card.rows > ol > li.decided-row')];
    expect(nextRows.map((r) => text(r.querySelector('span.decided-day.plan-num')))).toEqual(['1', '2']);
    expect(nextRows.map((r) => text(r.querySelector('span.decided-text.plan-text')))).toEqual(['Paying by card', 'Orders the day before']);
    expect(next.querySelector('ol')!.getAttribute('class')).toBe('news-list');

    const later = root.querySelector('section.plan-later')!;
    expect(text(later.querySelector('h2.section-title'))).toBe('Later');
    const laterRows = [...later.querySelectorAll('div.card.rows > ul > li.decided-row')];
    expect(laterRows.map((r) => text(r.querySelector('span.decided-text.muted.plan-text')))).toEqual(['A loyalty card', 'A second stand']);
    expect(later.querySelector('ul')!.getAttribute('class')).toBe('news-list');
  });

  it('planWidth is whole percents, rounded down', () => {
    expect(planWidth(1, 3)).toBe('w-33');
    expect(planWidth(2, 3)).toBe('w-66');
    expect(planWidth(299, 300)).toBe('w-99');
    expect(planWidth(0, 5)).toBe('w-0');
    expect(planWidth(5, 5)).toBe('w-100');
  });

  it('with total 0 draws the title and a quiet line, no bar', () => {
    const root = screen(withPlan({ ...PLAN, now: { ...PLAN.now, done: 0, total: 0 } }));
    expect(text(root.querySelector('.plan-now-title'))).toBe('A customer orders one cup');
    expect(text(root.querySelector('p.plan-quiet'))).toBe('Not counted yet');
    expect(root.querySelector('.bar-track')).toBeNull();
  });

  it('with now null draws "Nothing now." and no title', () => {
    const root = screen(withPlan({ ...PLAN, now: null }));
    expect(text(root.querySelector('p.plan-quiet'))).toBe('Nothing now.');
    expect(root.querySelector('.plan-now-title')).toBeNull();
  });

  it('leaves out Next when it is empty and Later when it is empty', () => {
    expect(screen(withPlan({ ...PLAN, next: [] })).querySelector('section.plan-next')).toBeNull();
    expect(screen(withPlan({ ...PLAN, next: [] })).querySelector('section.plan-later')).not.toBeNull();
    expect(screen(withPlan({ ...PLAN, later: [] })).querySelector('section.plan-later')).toBeNull();
    expect(screen(withPlan({ ...PLAN, later: [] })).querySelector('section.plan-next')).not.toBeNull();
  });

  it('with no block says "No plan yet." under the title', () => {
    const root = screen(withoutPlan());
    expect(root.matches('div.group-page[data-screen="plan"]')).toBe(true);
    expect(text(root.querySelector('h1.list-title'))).toBe('Plan');
    expect(text(root.querySelector('section.card > p'))).toBe('No plan yet.');
  });

  it('with no display says "Nothing here yet." in a card', () => {
    const root = screen(null);
    expect(root.matches('section.card[data-screen="plan"]')).toBe(true);
    expect(text(root.querySelector('p'))).toBe('Nothing here yet.');
  });

  it.each(forms)('on the %s form the first child is the back link and no element has a style attribute', (_name, display) => {
    const root = screen(display);
    const first = root.firstElementChild!;
    expect(first.matches('a.back[href="#/"]')).toBe(true);
    expect(root.querySelectorAll('[style]').length).toBe(0);
    expect(root.hasAttribute('style')).toBe(false);
  });

  it('draws a title with markup as text', () => {
    const root = screen(withPlan({ now: { id: 'x', title: '<b>x</b>', done: 1, total: 2 }, next: [{ id: 'y', title: '<b>x</b>' }], later: ['<b>x</b>'] }));
    expect(root.querySelector('b')).toBeNull();
    expect(text(root)).toContain('<b>x</b>');
  });
});

describe('an older page is unchanged by the block', () => {
  it('Home is the same, the Plan entry aside', () => {
    const a = renderHome(S(withPlan(PLAN)), NOW);
    a.querySelector('a[href="#/plan"]')!.remove();
    const b = renderHome(S(withoutPlan()), NOW);
    expect(a.outerHTML).toBe(b.outerHTML);
  });

  it('the list is the same', () => {
    expect(renderList(S(withPlan(PLAN))).outerHTML).toBe(renderList(S(withoutPlan())).outerHTML);
  });

  it('a group is the same', () => {
    const id = (exampleDisplayV2 as { groups: Array<{ id: string }> }).groups[0]!.id;
    expect(renderGroup(S(withPlan(PLAN)), id).outerHTML).toBe(renderGroup(S(withoutPlan()), id).outerHTML);
  });
});

describe('routing and the redraw', () => {
  it('route reads #/plan', () => {
    expect(route('#/plan')).toEqual({ screen: 'plan', arg: null });
  });

  it('load draws the plan screen at #/plan', async () => {
    location.hash = '#/plan';
    await load(async (url: string) => ok(url === '/api/state' ? state(withPlan(PLAN)) : {}), () => {}, [] as never);
    expect(app().querySelector('[data-screen="plan"]')).not.toBeNull();
    expect(text(app().querySelector('.plan-now-title'))).toBe('A customer orders one cup');
  });

  it('a redraw that drops the block shows "No plan yet." and throws nothing', async () => {
    location.hash = '#/plan';
    let body: unknown = state(withPlan(PLAN));
    const fetcher = async (url: string) => ok(url === '/api/state' ? body : {});
    const page = await load(fetcher, () => {}, [] as never);
    expect(app().querySelector('.plan-now')).not.toBeNull();
    body = state(withoutPlan());
    await page.refresh();
    expect(app().querySelector('[data-screen="plan"]')).not.toBeNull();
    expect(text(app())).toContain('No plan yet.');
    expect(app().querySelector('.plan-now')).toBeNull();
    expect(text(app())).not.toContain("Can't reach the dashboard");
  });
});

describe('wrapping', () => {
  const css = readFileSync(process.cwd() + '/site/public/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }));

  it('the body rule holds overflow-wrap: anywhere', () => {
    const body = rules.filter((r) => r.selector.split(',').map((s) => s.trim()).includes('body'));
    expect(body.some((r) => /overflow-wrap\s*:\s*anywhere/.test(r.body))).toBe(true);
  });

  it('no rule for the plan classes sets overflow-wrap or white-space', () => {
    const named = rules.filter((r) => /working-line|decided-text|decided-row|muted|panel-title|section-title/.test(r.selector));
    expect(named.length).toBeGreaterThan(0);
    for (const r of named) expect(r.body, r.selector).not.toMatch(/overflow-wrap|white-space/);
  });
});
