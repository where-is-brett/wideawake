// @vitest-environment happy-dom
// The address and tap-guard listeners are there from the start of `load`. The network is held by hand. Made-up values only.
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { h } from '../public/app/h.js';
import { SLOTS, load } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { useHeavyMoved } from '../public/app/view-held.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';

const CANT = "Can't reach the dashboard right now.";
const state = {
  me: { label: 'Me', owner: true },
  chat: true,
  display: exampleDisplayV2,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null,
  chats: {},
};

const answer = (status: number, body: unknown) => ({ ok: status === 200, status, json: async () => body });

/** Every state read and visit note waits until the test answers it; a pulse is never answered. */
const network = () => {
  const reads: ((res: unknown) => void)[] = [];
  const visits: ((res: unknown) => void)[] = [];
  const fetcher = (url: string): Promise<any> => new Promise((resolve) => {
    if (url === '/api/state') reads.push(resolve);
    else if (url === '/api/visit') visits.push(resolve);
  });
  return {
    fetcher,
    reads,
    visits,
    give: (body: unknown = state) => reads.shift()!(answer(200, body)),
    fail: () => reads.shift()!(answer(500, {})),
    noted: () => visits[visits.length - 1]!(answer(200, {})),
  };
};

const app = () => document.getElementById('app')!;
/** happy-dom sends `hashchange` in a later task, one a faked clock does not hold. */
const realSetTimeout = globalThis.setTimeout;
const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => realSetTimeout(r, 5));
};
const tap = async (selector: string) => {
  app().querySelector<HTMLAnchorElement>(selector)!.click();
  await settle();
};
const go = async (hash: string) => {
  location.hash = hash;
  await settle();
};
const home = () => app().querySelector('a.hero-count[href="#/list"]');
const list = () => app().querySelector('h1.list-title');

/** Runs the real `load` from home, counting the draws by the slot that is told of each. */
const start = async (look: unknown = null) => {
  const net = network();
  const draws = vi.fn();
  const answered = vi.fn();
  const page = (load as any)(net.fetcher, () => {}, [{ beforeDraw: draws }], look) as Promise<{ refresh: () => Promise<void> }>;
  void page.then(answered);
  await settle();
  return { net, draws, answered, page };
};

/** Each load adds its own listeners to the one window and document: they go after each test, with their options. */
let added: [EventTarget, string, any, any][] = [];
beforeEach(async () => {
  for (const target of [window, document] as EventTarget[]) {
    const add = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation((type: string, fn: any, options?: any) => {
      added.push([target, type, fn, options]);
      add(type, fn, options);
    });
  }
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  await go('#/');
});
afterEach(() => {
  for (const [target, type, fn, options] of added) target.removeEventListener(type, fn, options);
  added = [];
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('the state is drawn and the visit note hangs', () => {
  it('without a look, a link tapped draws its screen at once, and Back draws home', async () => {
    const { net, answered } = await start();
    net.give();
    await settle();
    expect(home()).not.toBeNull();

    await tap('a.hero-count');
    expect(list()).not.toBeNull();
    expect(home()).toBeNull();

    await tap('a.back');
    expect(home()).not.toBeNull();
    expect(list()).toBeNull();

    expect(answered).not.toHaveBeenCalled();
    expect(net.visits.length).toBe(1);
  });

  it('with a look, a link tapped draws the look\'s own screen at once, and Back draws home', async () => {
    const own = () => h('div', { 'data-made': 'list' }, h('a', { class: 'back', href: '#/' }, 'Home'));
    const { net, answered } = await start({ screens: { list: own } });
    net.give();
    await settle();

    await tap('a.hero-count');
    expect(app().querySelector('[data-made="list"]')).not.toBeNull();
    expect(home()).toBeNull();

    await tap('a.back');
    expect(home()).not.toBeNull();
    expect(app().querySelector('[data-made]')).toBeNull();

    expect(answered).not.toHaveBeenCalled();
    expect(net.visits.length).toBe(1);
  });
});

describe('before the first draw', () => {
  const own = () => h('h1', { class: 'list-title' }, "the look's list");
  it.each([['without a look', null], ['with a look', { screens: { list: own } }]])(
    '%s, a changed address draws nothing; the first state draws the new screen, once',
    async (_name, look) => {
      const { net, draws } = await start(look);
      await go('#/list');
      expect(draws).not.toHaveBeenCalled();
      expect(app().childNodes.length).toBe(0);
      expect(app().textContent).not.toContain(CANT);

      net.give();
      await settle();
      expect(list()).not.toBeNull();
      expect(draws).toHaveBeenCalledTimes(1);
      expect(net.visits.length).toBe(1);
    },
  );
});

describe('coming back to the page', () => {
  afterEach(() => {
    resetCardState();
    resetPageMemory();
    useHeavyMoved(null);
    setVisibility('visible');
    vi.useRealTimers();
  });

  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };

  it("before the visit note is answered, a tap at once answers nothing; after the guard's time it does", async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const f = await fakeDeps();
    useAnswering(f.deps);
    const net = network();
    const answered = vi.fn();
    void (load as any)(net.fetcher, () => {}, SLOTS.map((s) => (s === holdSlot ? {} : s))).then(answered);
    await settle();
    net.give(answeringState());
    await settle();
    await go('#/list');
    await tap('a[href="#/item/v2-confirm"]');
    await advance(600);
    const confirm = () => app().querySelector<HTMLButtonElement>('button.confirm')!;
    expect(confirm()).not.toBeNull();

    setVisibility('hidden');
    setVisibility('visible');
    const at = f.log.length;
    click(confirm(), () => {});
    await settle();
    await advance(0);
    expect(location.hash).toBe('#/item/v2-confirm');
    expect(f.log.slice(at)).toEqual([]);
    expect(net.reads.length).toBe(0);

    await advance(600);
    click(confirm(), () => {});
    await settle();
    await advance(0);
    expect(location.hash).toBe('#/confirm/v2-confirm/proposed');
    expect(answered).not.toHaveBeenCalled();
  });

  it('once load has answered, coming back starts the guard once and reads the state once', async () => {
    const { net, page } = await start();
    net.give();
    await settle();
    net.noted();
    await page;
    const moved = vi.fn();
    useHeavyMoved(moved);

    setVisibility('hidden');
    expect(moved).not.toHaveBeenCalled();
    setVisibility('visible');
    await settle();
    expect(moved).toHaveBeenCalledTimes(1);
    expect(net.reads.length).toBe(1);
    expect(net.visits.length).toBe(1);
  });
});

describe('after the first draw', () => {
  it('a failed first read leaves its card through an address change, and a later read draws the new screen', async () => {
    const { net, page } = await start();
    net.fail();
    const loaded = await page;
    expect(app().textContent).toContain(CANT);

    await go('#/list');
    expect(app().textContent).toContain(CANT);
    expect(list()).toBeNull();
    expect(net.visits.length).toBe(0);

    void loaded.refresh();
    await settle();
    net.give();
    await settle();
    expect(list()).not.toBeNull();
    expect(app().textContent).not.toContain(CANT);
    expect(net.visits.length).toBe(1);
  });

  it('once load has answered, one change of the address draws once', async () => {
    const { net, draws, page } = await start();
    net.give();
    await settle();
    net.noted();
    await page;
    draws.mockClear();

    await go('#/list');
    expect(list()).not.toBeNull();
    expect(draws).toHaveBeenCalledTimes(1);
    expect(net.visits.length).toBe(1);
  });
});
