// @vitest-environment happy-dom
// The router's seam: a look may draw a screen the router itself draws. Without one, and when one fails, today's drawing
// stands. Made-up values only.
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { h } from '../public/app/h.js';
import { resetHoldState, useHold } from '../public/app/answer.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { makeActions } from '../public/app/write.js';
import { renderHome } from '../public/app/view-home.js';
import { renderList } from '../public/app/view-list.js';
import { renderRun } from '../public/app/view-run.js';
import { renderItem, resetPageMemory } from '../public/app/view-item.js';
import { renderGroup } from '../public/app/view-group.js';
import { renderDecided, renderDecidedItem } from '../public/app/view-decided.js';
import { renderChat, resetChatState } from '../public/app/view-chat.js';
import { renderTokens } from '../public/app/view-tokens.js';
import { renderPlan } from '../public/app/view-plan.js';
import { renderSettings } from '../public/app/view-settings.js';
import { renderHeavyCard, resetHeavy } from '../public/app/view-heavy.js';
import { load } from '../public/app/router.js';
import { plainHome } from '../public/app/look/home.js';

const NOW = new Date('2026-12-23T02:00:00.000Z');
const CANT = "Can't reach the dashboard right now.";

const display = {
  ...exampleDisplayV2,
  plan: { now: { id: 'p-1', title: 'The intake form', done: 3, total: 5 }, next: [], later: [] },
};
const stateOf = (over: Record<string, unknown> = {}) => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display: display as unknown,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null,
  chats: {} as Record<string, unknown>,
  ...over,
});
const st = stateOf();

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const serve = (state: () => unknown) => async (url: string) => ok(url === '/api/state' ? state() : {});
const good = serve(() => st);
const app = () => document.getElementById('app')!;
const settle = async () => {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
};
const mountApp = () => {
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
};
/** What a `main` holding this one node would hold. */
const inMain = (node: Node) => {
  const main = document.createElement('main');
  main.append(node);
  return main.innerHTML;
};
/** `load` with a fourth argument: the look. */
const loadWith = async (fetcher: any, slots: any[] | undefined, look: unknown, reload: () => void = () => {}) => {
  const page = await (load as any)(fetcher, reload, slots, look);
  await settle();
  return page as { refresh: () => Promise<void> };
};
const open = async (hash: string, fetcher: any = good, slots: any[] | undefined = [], look: unknown = null) => {
  mountApp();
  location.hash = hash;
  return loadWith(fetcher, slots, look);
};

const act = () => makeActions(good as any, async () => {});
const s = st as any;
const SCREENS: [string, () => Node][] = [
  ['#/', () => renderHome(s, new Date())],
  ['#/list', () => renderList(s)],
  ['#/run', () => renderRun(s, null, null, new Date(), act())],
  ['#/item/v2-tap', () => renderItem(s, 'v2-tap', new Date(), act())],
  ['#/group/alpha', () => renderGroup(s, 'alpha')],
  ['#/decided', () => renderDecided(s)],
  ['#/decided/d-1', () => renderDecidedItem(s, 'd-1')],
  ['#/chat/v2-tap', () => renderChat(s, 'v2-tap', new Date(), act())],
  ['#/tokens', () => renderTokens(s)],
  ['#/plan', () => renderPlan(s)],
  ['#/settings', () => renderSettings(s, [], new Date())],
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  resetPageMemory();
  resetHoldState();
  resetChatState();
  resetHeavy();
  useHold(null);
  useIdbFactory(fakeIdb().factory as never);
  vi.stubGlobal('fetch', async () => ({ ...ok({ held: [] }), type: 'basic' }));
  // Each load adds its own listeners; a test that needs a redraw calls `refresh`.
  vi.spyOn(window, 'addEventListener').mockImplementation(() => {});
  vi.spyOn(document, 'addEventListener').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useIdbFactory(null);
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('without a look', () => {
  it.each(SCREENS)("without a look, %s is today's own drawing", async (hash, today) => {
    await open(hash);
    const got = app().innerHTML;
    expect(got).toBe(inMain(today()));
    expect(got).not.toContain(CANT);
  });

  it('a heavy card is today\'s, with the default slots', async () => {
    const heavy = {
      items: [{
        key: 'a'.repeat(64), project: 'proj-a', action: 'do-it', params: { n: '1' }, title: 'Decision: option 1',
        text: ['Pick one.', 'Option one: go left.'], group: 'g1', askedAt: '2026-12-22T09:00:00.000Z', goneAt: null,
      }],
      records: [],
      pausedSince: null,
    };
    const state = stateOf({ heavy });
    await open('#/heavy/g1', serve(() => state), undefined);
    expect(app().querySelector('[data-screen="heavy"] h2')!.textContent).toBe('Decision');
    expect(app().querySelectorAll('[role="radio"]').length).toBe(1);
    expect(app().innerHTML).toBe(inMain(renderHeavyCard(state as any, 'g1', new Date())));
  });

  it('a refused first read draws the unreachable card, with the default slots', async () => {
    const reload = vi.fn();
    mountApp();
    location.hash = '#/';
    await loadWith(async () => ({ ok: false, status: 403, json: async () => ({}) }), undefined, null, reload);
    expect(app().children.length).toBe(1);
    const card = app().querySelector('section.card[role="alert"]')!;
    expect(card.querySelector('p')!.textContent).toBe(CANT);
    expect(card.textContent).toBe(CANT + 'Retry');
    card.querySelector('button')!.click();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a failed refresh puts its line over the home of today, with the default slots', async () => {
    let down = false;
    const page = await open('#/', async (url: string) => (down ? { ok: false, status: 500, json: async () => ({}) } : good(url)), undefined);
    down = true;
    await page.refresh();
    await settle();
    const [notice, home] = [...app().children];
    expect(app().children.length).toBe(2);
    expect(notice!.getAttribute('role')).toBe('status');
    expect(notice!.querySelector('p')!.textContent).toBe("Couldn't refresh just now");
    expect(notice!.querySelector('button')!.textContent).toBe('Retry');
    expect(home!.outerHTML).toBe((renderHome(s, new Date()) as HTMLElement).outerHTML);
  });

  it('a redraw keeps a typed draft, its focus and its caret, with the default slots', async () => {
    let now = st;
    const page = await open('#/chat/v2-tap', serve(() => now), undefined);
    const field = app().querySelector('textarea')!;
    field.value = 'half a sentence';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.focus();
    field.setSelectionRange(3, 7);
    now = stateOf({ chats: { 'v2-tap': { settledAt: null, messages: [{ from: 'lead', text: 'One more thing.', at: '2026-12-22T10:00:00Z', pickedUpAt: null }] } } });
    await page.refresh();
    await settle();
    const after = app().querySelector('textarea')!;
    expect(after).not.toBe(field);
    expect(after.value).toBe('half a sentence');
    expect(document.activeElement).toBe(after);
    expect([after.selectionStart, after.selectionEnd]).toEqual([3, 7]);
    expect(app().textContent).toContain('One more thing.');
    expect(app().innerHTML).toBe(inMain(renderChat(now as any, 'v2-tap', new Date(), act())));
  });

  it("a look with empty screens draws every screen as without a look", async () => {
    for (const [hash, today] of SCREENS) {
      await open(hash, good, [], { screens: {} });
      expect(app().innerHTML, hash).toBe(inMain(today()));
      expect(app().textContent, hash).not.toContain(CANT);
    }
  });

  it('the fetcher alone, as main.js calls load, draws every screen as an empty look does, with the default slots', async () => {
    for (const [hash] of SCREENS) {
      await open(hash, good, undefined, { screens: {} });
      const empty = app().innerHTML;
      mountApp();
      location.hash = hash;
      await load(good as any);
      await settle();
      expect(app().innerHTML, hash).toBe(empty);
      expect(app().children.length, hash).toBeGreaterThan(0);
      expect(app().textContent, hash).not.toContain(CANT);
    }
  });
});

const made = (name: string) => h('div', { 'data-made': name }, 'look ' + name);

describe('with a look', () => {
  it('screens.home draws home with now, entries and act; every other screen is still today\'s', async () => {
    const calls: [any, any][] = [];
    const home = vi.fn((state: any, ctx: any) => (calls.push([state, ctx]), made('home')));
    const entry = h('a', { href: '#/answers' }, 'an entry');
    const slots = [{ homeEntry: () => entry, header: () => h('p', { 'data-hdr': '1' }, 'header') }];
    let now = st;
    const page = await open('#/', serve(() => now), slots, { screens: { home } });
    expect(app().innerHTML).toBe('<p data-hdr="1">header</p><div data-made="home">look home</div>');
    expect(home).toHaveBeenCalledTimes(1);
    const [state, ctx] = calls[0]!;
    expect(state.me).toEqual(st.me);
    expect(ctx.now).toBeInstanceOf(Date);
    expect(ctx.now.getTime()).toBe(NOW.getTime());
    expect(ctx.entries.length).toBe(1);
    expect(ctx.entries[0]).toBe(entry);
    expect(ctx.rows).toEqual([]);
    expect(ctx.arg).toBeNull();
    expect(ctx.item).toBeNull();
    expect(Object.keys(ctx.act).sort()).toEqual(Object.keys(act()).sort());

    // A second draw has a time of its own.
    vi.setSystemTime(NOW.getTime() + 60_000);
    now = stateOf({ previousVisit: null, chats: { 'd-1': { settledAt: null, messages: [] } } });
    await page.refresh();
    await settle();
    expect(home).toHaveBeenCalledTimes(2);
    expect(calls[1]![1].now).not.toBe(ctx.now);
    expect(calls[1]![1].now.getTime()).toBe(NOW.getTime() + 60_000);
    vi.setSystemTime(NOW);

    for (const [hash, today] of SCREENS.slice(1)) {
      await open(hash, good, [], { screens: { home } });
      expect(app().innerHTML, hash).toBe(inMain(today()));
    }
    expect(home).toHaveBeenCalledTimes(2);
  });

  it('screens.settings gets the slots\' rows and no entries; screens.run gets the arg and the item', async () => {
    const seen: Record<string, any> = {};
    const look = {
      screens: {
        settings: (_s: unknown, ctx: unknown) => ((seen.settings = ctx), made('settings')),
        run: (_s: unknown, ctx: unknown) => ((seen.run = ctx), made('run')),
      },
    };
    const row = h('div', { 'data-setting': 'key' }, 'a row');
    const slots = [{ settings: () => row, homeEntry: () => h('p', null, 'entry') }];
    await open('#/settings', good, slots, look);
    expect(app().textContent).toBe('look settings');
    expect(seen.settings.rows.length).toBe(1);
    expect(seen.settings.rows[0]).toBe(row);
    expect(seen.settings.entries).toEqual([]);
    await open('#/run/alpha/v2-tap', good, slots, look);
    expect(app().textContent).toBe('look run');
    expect([seen.run.arg, seen.run.item]).toEqual(['alpha', 'v2-tap']);
    expect(seen.run.rows).toEqual([]);
    expect(seen.run.entries).toEqual([]);
  });

  it.each([
    ['throws', () => { throw new Error('boom'); }],
    ['gives a string', () => 'text'],
    ['gives nothing', () => undefined],
  ])("a home that %s leaves today's home in the same draw", async (_name, draws) => {
    const home = vi.fn(draws as () => unknown);
    await open('#/', good, [], { screens: { home } });
    expect(home).toHaveBeenCalledTimes(1);
    expect(app().innerHTML).toBe(inMain(renderHome(s, new Date())));
    expect(app().textContent).not.toContain(CANT);
  });

  it("when today's function fails too, the unreachable card is drawn as today", async () => {
    const home = vi.fn(() => {
      throw new Error('boom');
    });
    await open('#/', serve(() => stateOf({ display: {} })), [], { screens: { home } });
    expect(home).toHaveBeenCalledTimes(1);
    expect(app().textContent).toBe(CANT + 'Retry');
  });

  it('a hash that belongs to a slot never calls the look', async () => {
    const confirm = vi.fn(() => made('confirm'));
    const answers = vi.fn(() => made('answers'));
    const look = { screens: { home: () => made('home'), confirm, answers } };
    await open('#/', good, [], look);
    expect(app().textContent).toBe('look home');
    for (const hash of ['#/confirm/v2-tap/proposed', '#/answers']) {
      await open(hash, good, [], look);
      expect(app().textContent, hash).toBe('HomeNothing here.');
    }
    expect(confirm).not.toHaveBeenCalled();
    expect(answers).not.toHaveBeenCalled();
  });

  it("a look that takes the entries or rows apart and then throws leaves today's screen with them", async () => {
    const entry = h('a', { class: 'card entry', href: '#/answers' }, 'an entry');
    const row = h('div', { class: 'role-row', 'data-setting': 'other' }, 'a row');
    const takes = (part: 'entries' | 'rows') => (_s: unknown, ctx: any) => {
      document.createElement('div').append(...ctx[part]);
      ctx[part].length = 0;
      throw new Error('boom');
    };
    const slots = [{ homeEntry: () => entry, settings: () => row }];
    const look = { screens: { home: takes('entries'), settings: takes('rows') } };
    await open('#/', good, slots, look);
    expect(app().innerHTML).toBe(inMain(renderHome(s, new Date(), [entry.cloneNode(true) as Node])));
    await open('#/settings', good, slots, look);
    expect(app().innerHTML).toBe(inMain(renderSettings(s, [row.cloneNode(true) as Node], new Date())));
  });

  it('the plain home draws home through load, with the slots\' entries', async () => {
    const home = vi.fn(plainHome);
    const entry = h('a', { class: 'card entry', href: '#/answers' }, 'an entry');
    await open('#/', good, [{ homeEntry: () => entry }], { screens: { home } });
    expect(home.mock.results.map((r) => r.type)).toEqual(['return']);
    expect(app().children.length).toBe(1);
    expect(app().firstElementChild!.matches('div.plain-home[data-screen="home"]')).toBe(true);
    expect(app().querySelector('h1')!.textContent).toBe('Wed 23 Dec 2026');
    expect(app().querySelector('.plain-home a[href="#/answers"]')).toBe(entry);
  });

  it("where the plain home cannot read a display today's home can, today's stands", async () => {
    // The plain home reads the project's name; today's home does not.
    const state = stateOf({ display: { ...display, project: undefined } });
    const home = vi.fn(plainHome);
    await open('#/', serve(() => state), [], { screens: { home } });
    expect(home.mock.results.map((r) => r.type)).toEqual(['throw']);
    expect(app().innerHTML).toBe(inMain(renderHome(state as any, new Date())));
    expect(app().textContent).not.toContain(CANT);
  });

  it('load still has one parameter without a default', () => {
    expect(load.length).toBe(1);
  });
});
