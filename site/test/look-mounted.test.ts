// @vitest-environment happy-dom
// The router's seam, second part: a look's screen that stays on the page across redraws, and a look that asks for a
// redraw. Made-up values only.
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { h } from '../public/app/h.js';
import { resetHoldState, useHold } from '../public/app/answer.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { renderHome } from '../public/app/view-home.js';
import { renderList } from '../public/app/view-list.js';
import { renderDecided } from '../public/app/view-decided.js';
import { renderSettings } from '../public/app/view-settings.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { resetChatState } from '../public/app/view-chat.js';
import { resetHeavy } from '../public/app/view-heavy.js';
import { useAboveMoved } from '../public/app/view-held.js';
import { load } from '../public/app/router.js';

const NOW = new Date('2026-12-23T02:00:00.000Z');
const CANT = "Can't reach the dashboard right now.";
const NOTICE = "Couldn't refresh just now";
const LINE = 'The new look could not draw this.';

const display = {
  ...exampleDisplayV2,
  // Recent, so that ten minutes on the stale line is still not due.
  built: { ...exampleDisplayV2.built, at: '2026-12-23T01:55:00Z' },
  plan: { now: { id: 'p-1', title: 'The intake form', done: 3, total: 5 }, next: [], later: [] },
};
const stateOf = (over: Record<string, unknown> = {}) => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display: display as unknown,
  receivedAt: '2026-12-23T01:56:00Z',
  holds: [] as string[],
  previousVisit: null,
  chats: {} as Record<string, unknown>,
  ...over,
});

/** What the made-up server holds now. A test changes `state` so that a refresh has something new to draw. */
let server: { state: any; down: boolean };
let changes = 0;
const change = () => {
  changes += 1;
  server.state = stateOf({ chats: { 'd-1': { settledAt: null, messages: [], changes } } });
};
const fetcher = async (url: string) => {
  if (server.down) return { ok: false, status: 500, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => (url === '/api/state' ? server.state : {}) };
};

const app = () => document.getElementById('app')!;
const settle = async () => {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
};
type Page = { refresh: () => Promise<void>; redraw: () => void };
/** happy-dom fires hashchange from its own timer, which the fake clock does not hold: this waits for it. */
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const moved = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
  location.hash = hash;
  await moved;
  await settle();
};
const open = async (hash: string, look: unknown, slots: any[] = []): Promise<Page> => {
  await go(hash);
  const page = await (load as any)(fetcher, () => {}, slots, look);
  await settle();
  return page as Page;
};
const refresh = async (page: Page) => {
  await page.refresh();
  await settle();
};

/** A look's screen function that gives a `Mounted`, with a count of what the router did with it. */
function mounting(over: { update?: () => void; leave?: () => void } = {}) {
  const calls = { made: 0, update: 0, leave: 0, updates: [] as [any, any][], nodes: [] as Element[] };
  const fn = vi.fn((_state: any, _ctx: any) => {
    calls.made += 1;
    const node = h('div', { class: 'mounted' }, h('button', { type: 'button' }, 'inside'), h('div', { class: 'scroller' }, 'long'));
    calls.nodes.push(node);
    return {
      node,
      update: (state: any, ctx: any) => {
        calls.update += 1;
        calls.updates.push([state, ctx]);
        over.update?.();
      },
      leave: () => {
        calls.leave += 1;
        over.leave?.();
      },
    };
  });
  return { fn, calls };
}

const headerSlot = { header: () => h('p', { class: 'header' }, 'header') };
const throws = () => {
  throw new Error('boom');
};
/** Today's home of the server's state, as the HTML of one node. */
const todaysHome = () => (renderHome(server.state, new Date()) as HTMLElement).outerHTML;
const lines = () => app().querySelectorAll('p.status.look-line');

const added: [EventTarget, string, any][] = [];
const aboveMovedSpy = vi.fn();

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  resetPageMemory();
  resetHoldState();
  resetChatState();
  resetHeavy();
  useHold(null);
  useIdbFactory(fakeIdb().factory as never);
  vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, type: 'basic', json: async () => ({ held: [] }) }));
  // Each load adds its own listeners: they are taken off after the test.
  for (const target of [window, document] as EventTarget[]) {
    const real = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) added.push([target, type, fn]);
      real(type, fn, o);
    }) as never);
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  aboveMovedSpy.mockClear();
  useAboveMoved(aboveMovedSpy);
  changes = 0;
  server = { state: stateOf(), down: false };
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
});
afterEach(() => {
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useIdbFactory(null);
  useAboveMoved(null);
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('a mounted screen', () => {
  it('keeps the node of a mounted home across a refresh', async () => {
    const { fn, calls } = mounting();
    const page = await open('#/', { screens: { home: fn } }, [headerSlot]);
    const node = app().querySelector('.mounted');
    expect(node).not.toBeNull();
    let removed = 0;
    let came = 0;
    const seen = new MutationObserver((all) => {
      for (const m of all) {
        if ([...m.removedNodes].includes(node!)) removed++;
        came += m.addedNodes.length;
      }
    });
    seen.observe(app(), { childList: true });
    change();
    await refresh(page);
    expect(app().querySelector('.mounted')).toBe(node);
    expect([removed, calls.made, calls.update, calls.leave]).toEqual([0, 1, 1, 0]);
    // The observer saw the new header come in, so its silence about the node counts.
    expect(came).toBeGreaterThan(0);
    expect(app().lastElementChild).toBe(node);
    expect(app().querySelectorAll('.header')).toHaveLength(1);
    expect(app().children).toHaveLength(2);
    const [state, ctx] = calls.updates[0]!;
    expect(state.chats).toEqual(server.state.chats);
    expect(ctx.now.getTime()).toBe(NOW.getTime());
    expect(Object.keys(ctx).sort()).toEqual(['act', 'arg', 'entries', 'item', 'now', 'rows']);
  });

  it('a failed refresh puts the notice above the kept node, and the next good one takes it out', async () => {
    const { fn, calls } = mounting();
    const page = await open('#/', { screens: { home: fn } }, [headerSlot]);
    const node = app().querySelector('.mounted')!;
    expect(node).not.toBeNull();
    server.down = true;
    await refresh(page);
    expect(app().querySelector('.mounted')).toBe(node);
    expect(app().children).toHaveLength(3);
    expect(app().firstElementChild!.textContent).toContain(NOTICE);
    expect(app().lastElementChild).toBe(node);
    server.down = false;
    await refresh(page);
    expect(app().querySelector('.mounted')).toBe(node);
    expect(app().textContent).not.toContain(NOTICE);
    expect(app().children).toHaveLength(2);
    expect([calls.made, calls.leave]).toEqual([1, 0]);
  });

  it('a kept node taken out between two draws comes back as the last child, not made anew', async () => {
    const { fn, calls } = mounting();
    const page = await open('#/', { screens: { home: fn } }, [headerSlot]);
    const node = app().querySelector('.mounted')!;
    expect(node).not.toBeNull();
    node.remove();
    change();
    await refresh(page);
    expect(app().lastElementChild).toBe(node);
    expect(app().children).toHaveLength(2);
    expect([calls.made, calls.update, calls.leave]).toEqual([1, 1, 0]);
  });

  it('the focus and the scroll of an element inside stay', async () => {
    const { fn } = mounting();
    const page = await open('#/', { screens: { home: fn } }, [headerSlot]);
    const button = app().querySelector<HTMLButtonElement>('.mounted button')!;
    expect(button).not.toBeNull();
    const scroller = app().querySelector<HTMLElement>('.mounted .scroller')!;
    button.focus();
    scroller.scrollTop = 40;
    change();
    await refresh(page);
    expect(button.isConnected).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(scroller.scrollTop).toBe(40);
  });

  it('going to another screen calls leave once, and coming back makes a new one', async () => {
    const atLeave: (Element | null)[] = [];
    const { fn, calls } = mounting({ leave: () => atLeave.push(app().querySelector('[data-screen="list"]')) });
    await open('#/', { screens: { home: fn } });
    const first = app().querySelector('.mounted');
    expect(first).not.toBeNull();
    await go('#/list');
    expect(calls.leave).toBe(1);
    // Before the new screen went in.
    expect(atLeave).toEqual([null]);
    expect(app().innerHTML).toBe((renderList(server.state) as HTMLElement).outerHTML);
    await go('#/');
    expect([calls.made, calls.update, calls.leave]).toEqual([2, 0, 1]);
    expect(app().querySelector('.mounted')).toBe(calls.nodes[1]);
    expect(calls.nodes[1]).not.toBe(first);
  });

  it('one function for two screens is left and made anew between them', async () => {
    const { fn, calls } = mounting();
    await open('#/', { screens: { home: fn, list: fn } });
    await go('#/list');
    expect([calls.made, calls.update, calls.leave]).toEqual([2, 0, 1]);
    expect(app().children).toHaveLength(1);
    expect(app().firstElementChild).toBe(calls.nodes[1]);
  });

  it('another function for the same screen leaves the old one and is called', async () => {
    const old = mounting();
    const next = mounting();
    const look = { screens: { home: old.fn } };
    const page = await open('#/', look);
    look.screens = { home: next.fn };
    change();
    await refresh(page);
    expect([old.calls.update, old.calls.leave, next.calls.made]).toEqual([0, 1, 1]);
    expect(app().children).toHaveLength(1);
    expect(app().firstElementChild).toBe(next.calls.nodes[0]);
  });

  it('the unreachable card calls leave', async () => {
    const { fn, calls } = mounting();
    // A slot screen that throws draws the unreachable card while a state is at hand.
    const slots = [{}, {}, {}, {}, { screens: { answers: throws } }, {}, {}];
    await open('#/', { screens: { home: fn } }, slots);
    expect(app().querySelector('.mounted')).not.toBeNull();
    await go('#/answers');
    expect(app().textContent).toBe(CANT + 'Retry');
    expect(app().children).toHaveLength(1);
    expect(calls.leave).toBe(1);
  });

  it('a leave that throws leaves the next screen drawn', async () => {
    const { fn, calls } = mounting({ leave: throws });
    await open('#/', { screens: { home: fn } });
    expect(app().querySelector('.mounted')).not.toBeNull();
    await go('#/list');
    expect(calls.leave).toBe(1);
    expect(app().innerHTML).toBe((renderList(server.state) as HTMLElement).outerHTML);
  });

  it('a session head and a strip put in between two draws are gone after a draw whose headers give nothing', async () => {
    const { fn } = mounting();
    const page = await open('#/', { screens: { home: fn } }, [{ header: () => null }, { header: () => null }]);
    const node = app().querySelector('.mounted')!;
    expect(node).not.toBeNull();
    node.before(h('header', { class: 'session-head' }, 'session'), h('div', { class: 'strip' }, 'strip'));
    node.after(h('div', { class: 'strip' }, 'after'));
    app().append(document.createTextNode('stray'));
    change();
    await refresh(page);
    expect([...app().childNodes]).toHaveLength(1);
    expect(app().firstChild).toBe(node);
  });
});

describe('a look that fails', () => {
  it('an update that throws draws today\'s home under the line, and the function is not called again', async () => {
    const { fn, calls } = mounting({ update: throws });
    const page = await open('#/', { screens: { home: fn }, line: LINE }, [headerSlot]);
    expect(app().querySelector('.mounted')).not.toBeNull();
    change();
    await refresh(page);
    const check = () => {
      expect(app().querySelector('.mounted')).toBeNull();
      expect(lines()).toHaveLength(1);
      expect(lines()[0]!.textContent).toBe(LINE);
      expect((lines()[0]!.nextElementSibling as HTMLElement).outerHTML).toBe(todaysHome());
      expect(app().querySelectorAll('.header')).toHaveLength(1);
      expect(app().textContent).not.toContain(CANT);
    };
    check();
    change();
    await refresh(page);
    change();
    await refresh(page);
    check();
    expect([fn.mock.calls.length, calls.update, calls.leave]).toEqual([1, 1, 1]);
  });

  it.each([
    ['throws', throws],
    ['gives a string', () => 'text'],
    ['gives nothing', () => undefined],
    ['gives a node with no leave', () => ({ node: h('div', null), update: () => {} })],
  ])('a function for decided that %s is called once, and today\'s stands under the line', async (_name, draws) => {
    const decided = vi.fn(draws as () => unknown);
    const page = await open('#/decided', { screens: { decided }, line: LINE });
    change();
    await refresh(page);
    change();
    await refresh(page);
    expect(decided).toHaveBeenCalledTimes(1);
    expect(lines()).toHaveLength(1);
    expect(lines()[0]!.textContent).toBe(LINE);
    expect((lines()[0]!.nextElementSibling as HTMLElement).outerHTML).toBe((renderDecided(server.state) as HTMLElement).outerHTML);
    expect(app().children).toHaveLength(2);
  });

  it('without a line in the look, today\'s stands alone, and the function is still called once', async () => {
    const home = vi.fn(throws);
    const page = await open('#/', { screens: { home } });
    change();
    await refresh(page);
    expect(home).toHaveBeenCalledTimes(1);
    expect(app().innerHTML).toBe(todaysHome());
  });

  it('a failure counts for one screen name and one function', async () => {
    const fn = vi.fn((state: any, ctx: any) => (location.hash === '#/decided' ? throws() : h('div', { class: 'made' }, 'look')));
    const other = vi.fn(() => h('div', { class: 'other' }, 'another'));
    const look = { screens: { home: fn, decided: fn } as Record<string, any> };
    const page = await open('#/decided', look);
    await go('#/');
    expect(app().querySelector('.made')).not.toBeNull();
    await go('#/decided');
    expect(fn).toHaveBeenCalledTimes(2);
    look.screens.decided = other;
    change();
    await refresh(page);
    expect(other).toHaveBeenCalledTimes(1);
    expect(app().querySelector('.other')).not.toBeNull();
  });

  it('the guard starts again when the line comes, and when it goes', async () => {
    const { fn } = mounting({ update: throws });
    const page = await open('#/', { screens: { home: fn }, line: LINE });
    expect(aboveMovedSpy).not.toHaveBeenCalled();
    change();
    await refresh(page);
    expect(lines()).toHaveLength(1);
    expect(aboveMovedSpy).toHaveBeenCalledTimes(1);
    change();
    await refresh(page);
    expect(aboveMovedSpy).toHaveBeenCalledTimes(1);
    await go('#/list');
    expect(lines()).toHaveLength(0);
    expect(aboveMovedSpy).toHaveBeenCalledTimes(2);
  });
});

describe('redraw', () => {
  it('after the look has taken its screens away, draws today\'s home', async () => {
    const { fn, calls } = mounting();
    const look = { screens: { home: fn } as Record<string, any> };
    const page = await open('#/', look);
    expect(app().querySelector('.mounted')).not.toBeNull();
    look.screens = {};
    page.redraw();
    expect(app().innerHTML).toBe(todaysHome());
    expect(calls.leave).toBe(1);
    expect(lines()).toHaveLength(0);
  });

  it('before a first good state, draws the unreachable card', async () => {
    server.down = true;
    const page = await open('#/', { screens: {} });
    app().replaceChildren();
    page.redraw();
    expect(app().textContent).toBe(CANT + 'Retry');
  });
});

describe('a draw asked for during a draw', () => {
  it('from a leave after an update has thrown, leaves today\'s home under the line, the function called once', async () => {
    let page: Page;
    const { fn, calls } = mounting({ update: throws, leave: () => page.redraw() });
    page = await open('#/', { screens: { home: fn }, line: LINE });
    change();
    await refresh(page);
    expect([fn.mock.calls.length, calls.update, calls.leave]).toEqual([1, 1, 1]);
    expect(app().querySelector('.mounted')).toBeNull();
    expect(lines()).toHaveLength(1);
    expect((lines()[0]!.nextElementSibling as HTMLElement).outerHTML).toBe(todaysHome());
    expect(app().children).toHaveLength(2);
  });

  it('from a screen function, mounts one screen and keeps it', async () => {
    const { fn, calls } = mounting();
    const look = { screens: {} as Record<string, any> };
    const page = await open('#/', look);
    look.screens.home = (state: any, ctx: any) => {
      const made = fn(state, ctx);
      if (calls.made === 1) page.redraw();
      return made;
    };
    page.redraw();
    expect([calls.made, calls.update, calls.leave]).toEqual([1, 1, 0]);
    expect(app().children).toHaveLength(1);
    expect(app().firstElementChild).toBe(calls.nodes[0]);
  });

  it('from an update that changes the screens, draws the new one and counts no failure', async () => {
    let page: Page;
    // The new screen is a plain node: nothing stays mounted once it is drawn.
    const next = vi.fn(() => h('div', { class: 'next' }, 'another'));
    const look = { screens: {} as Record<string, any>, line: LINE };
    const old = mounting({
      update: () => {
        look.screens = { home: next };
        page.redraw();
      },
    });
    look.screens = { home: old.fn };
    page = await open('#/', look);
    change();
    await refresh(page);
    expect([old.calls.update, old.calls.leave, next.mock.calls.length]).toEqual([1, 1, 1]);
    expect(app().innerHTML).toBe('<div class="next">another</div>');
    look.screens = { home: old.fn };
    page.redraw();
    expect(old.calls.made).toBe(2);
    expect(lines()).toHaveLength(0);
  });

  it('from an update that always asks, runs one more draw and no other', async () => {
    let page: Page;
    const { fn, calls } = mounting({ update: () => page.redraw() });
    page = await open('#/', { screens: { home: fn } });
    change();
    await refresh(page);
    expect(calls.update).toBe(2);
    change();
    await refresh(page);
    expect(calls.update).toBe(4);
    expect(app().firstElementChild).toBe(calls.nodes[0]);
  });
});

describe('a draw that fails after the mounted screen was updated', () => {
  it('leaves it once and draws the unreachable card alone', async () => {
    const { fn, calls } = mounting();
    let draws = 0;
    // The document's body cannot go into #app: putting the header in throws.
    const slots = [{ header: () => (++draws === 2 ? document.body : null) }];
    const page = await open('#/', { screens: { home: fn } }, slots);
    change();
    await refresh(page);
    expect(app().textContent).toBe(CANT + 'Retry');
    expect(app().children).toHaveLength(1);
    expect([calls.update, calls.leave]).toEqual([1, 1]);
  });
});

describe('a draft in a screen that stays', () => {
  it('keeps its focus and backward selection without being restored', async () => {
    const field = h('textarea', { 'data-draft': 'k', 'aria-label': 'Draft' }) as HTMLTextAreaElement;
    const node = h('div', { class: 'mounted' }, field);
    const home = () => ({ node, update: () => {}, leave: () => {} });
    const page = await open('#/', { screens: { home } }, [headerSlot]);
    field.value = 'half a sentence';
    field.focus();
    field.setSelectionRange(2, 6, 'backward');
    const focus = vi.spyOn(field, 'focus');
    const select = vi.spyOn(field, 'setSelectionRange');
    change();
    await refresh(page);
    expect(focus).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual([2, 6, 'backward']);
  });
});

describe('a draft that an update replaces', () => {
  it('gives the new textarea the focus and the caret', async () => {
    const draft = () => {
      const field = h('textarea', { 'data-draft': 'k', 'aria-label': 'Draft' }) as HTMLTextAreaElement;
      field.value = 'half a sentence';
      return field;
    };
    const first = draft();
    const next = draft();
    const node = h('div', { class: 'mounted' }, first);
    const home = () => ({ node, update: () => first.replaceWith(next), leave: () => {} });
    const page = await open('#/', { screens: { home } }, [headerSlot]);
    first.focus();
    first.setSelectionRange(3, 7);
    change();
    await refresh(page);
    expect(document.activeElement).toBe(next);
    expect([next.selectionStart, next.selectionEnd]).toEqual([3, 7]);
  });
});

describe('the slots\' Home entries', () => {
  const entrySlot = () => {
    const entry = h('a', { class: 'card entry', href: '#/answers' }, 'an entry');
    return { entry, homeEntry: vi.fn(() => entry) };
  };

  it('are in ctx.entries on a decided that the look draws itself', async () => {
    const slot = entrySlot();
    const decided = vi.fn((_state: any, _ctx: any) => h('div', { class: 'made' }, 'look'));
    await open('#/decided', { screens: { decided } }, [slot]);
    const ctx = decided.mock.calls[0]![1];
    expect(ctx.entries).toHaveLength(1);
    expect(ctx.entries[0]).toBe(slot.entry);
    expect(ctx.rows).toEqual([]);
  });

  it.each([
    ['a look that does not draw it', { screens: { home: () => h('div', null) } }],
    ['no look', null],
  ])('are not asked for on decided with %s', async (_name, look) => {
    const slot = entrySlot();
    await open('#/decided', look, [slot]);
    expect(slot.homeEntry).not.toHaveBeenCalled();
    expect(app().innerHTML).toBe((renderDecided(server.state) as HTMLElement).outerHTML);
  });
});

describe('a Mac line that the clock alone has changed', () => {
  const tenMinutesOn = async (page: Page) => {
    vi.setSystemTime(NOW.getTime() + 600_000);
    await refresh(page);
  };
  beforeEach(() => {
    server.state = stateOf({ mac: { seenAt: '2026-12-23T01:59:00Z', wake: 'on' } });
  });

  it('redraws Settings where the look draws it', async () => {
    const settings = vi.fn(() => h('div', { class: 'made' }, 'look'));
    const page = await open('#/settings', { screens: { settings } });
    await tenMinutesOn(page);
    expect(settings).toHaveBeenCalledTimes(2);
  });

  it('does not redraw Settings where the look does not draw it', async () => {
    const page = await open('#/settings', { screens: { home: () => h('div', null) } });
    const node = app().firstElementChild;
    expect((node as HTMLElement).outerHTML).toBe((renderSettings(server.state, [], new Date()) as HTMLElement).outerHTML);
    await tenMinutesOn(page);
    expect(app().firstElementChild).toBe(node);
  });
});
