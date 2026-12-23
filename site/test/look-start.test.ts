// @vitest-environment happy-dom
// The two start pages of a look, and what dresses them before the lock opens: look/dress.js, look/start.js and
// look/start-list.js. happy-dom loads no stylesheet, so each sheet's answer is sent to its link by hand. Made-up values only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readChoice, writeChoice } from '../public/app/look/choice.js';
import { DEFAULT_THEME } from '../public/app/look/themes.js';

// Read by a path in a variable, so that each case fails on its own while a module is missing.
const DRESS_JS = '../public/app/look/dress.js';
const START_JS = '../public/app/look/start.js';
const LIST_START_JS = '../public/app/look/start-list.js';
const HOME_JS = '../public/app/look/home.js';
const AREA_JS = '../public/app/look/area.js';
const DECIDED_JS = '../public/app/look/decided.js';
const PLAN_JS = '../public/app/look/plan.js';
const LOCK_JS = '../public/app/lock.js';
const ROUTER_JS = '../public/app/router.js';
const FETCH_JS = '../public/app/page-fetch.js';
const HELD_JS = '../public/app/view-held.js';

const THEMES = [
  { id: DEFAULT_THEME, name: 'Harbour', bar: { light: '#DDEEF0', dark: '#0A1A1C' } },
  { id: 'quay', name: 'Quay', bar: { light: '#F0E8DD', dark: '#1C140A' } },
];
const WORDS = ['harbour', 'quay', 'today'];
const BEFORE = ['#F2F2F7', '#000000'];
const APP_CSS = '/app.css';
const sheetOf = (id: string) => `/app/themes/${id}/theme.css`;

const dressing = async (o?: Record<string, unknown>) => (await import(/* @vite-ignore */ DRESS_JS)).dress(o);

// The links stand here, out of the document.
let holder: HTMLElement;
let base: HTMLLinkElement;
const attach = (link: HTMLLinkElement) => {
  holder.append(link);
};
const links = () => [...holder.querySelectorAll('link')];
const hrefs = () => links().map((l) => l.getAttribute('href'));
const send = (link: Element, type: 'load' | 'error') => link.dispatchEvent(new Event(type));
const bars = () =>
  ['light', 'dark'].map((s) => document.querySelector(`meta[name="theme-color"][media="(prefers-color-scheme: ${s})"]`)!.getAttribute('content'));
const themeAttr = () => document.documentElement.getAttribute('data-theme');

function head() {
  const metas = ['light', 'dark'].map((scheme, i) => {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    meta.setAttribute('content', BEFORE[i]!);
    meta.setAttribute('media', `(prefers-color-scheme: ${scheme})`);
    return meta;
  });
  // No rel and no href, so happy-dom fetches nothing.
  base = document.createElement('link');
  base.setAttribute('data-look', 'base');
  document.head.replaceChildren(...metas, base);
  document.documentElement.removeAttribute('data-theme');
  holder = document.createElement('div');
}

/** What `ready` has given so far, or 'open' while it has given nothing. */
function watch(ready: Promise<string>) {
  const seen = { kind: 'open' };
  void ready.then(
    (k) => (seen.kind = k),
    () => (seen.kind = 'rejected'),
  );
  return seen;
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

/** What the base link's `sheet` is: with rules, empty (a sheet that failed, in a real browser), or one that may not be read. */
const RULES = { cssRules: [{}] };
const EMPTY = { cssRules: [] };
const BARRED = {
  get cssRules(): never {
    throw new Error('not yours to read');
  },
};
const sheetOn = (sheet: object) => Object.defineProperty(base, 'sheet', { value: sheet, configurable: true });
const throwing = () => {
  throw new Error('attach broke');
};

describe('the start pages', () => {
  const read = (p: string) => readFileSync(join(__dirname, '..', 'public', p), 'utf8').split('\n');
  it.each([
    ['index.html', 'look/index.html', '<script type="module" src="/app/main.js"></script>', '<script type="module" src="/app/look/start.js"></script>'],
    ['list/index.html', 'look/list/index.html', '<script type="module" src="/app/list.js"></script>', '<script type="module" src="/app/look/start-list.js"></script>'],
  ])('%s and %s differ in the stylesheet and the script alone', (today, look, oldScript, newScript) => {
    const a = read(today);
    const b = read(look);
    expect(b).toHaveLength(a.length);
    const differing = a.flatMap((line, i) => (line === b[i] ? [] : [[line, b[i]]]));
    expect(differing).toEqual([
      ['<link rel="stylesheet" href="/app.css">', '<link rel="stylesheet" href="/app/look/base.css" data-look="base">'],
      [oldScript, newScript],
    ]);
  });
});

describe('dress', () => {
  beforeEach(() => {
    head();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('waits 4000 ms for a sheet', async () => {
    expect((await import(/* @vite-ignore */ DRESS_JS)).SHEET_WAIT_MS).toBe(4000);
  });

  describe('with the base sheet not loaded', () => {
    it.each(['today', 'harbour', 'quay', 'gone', null])('the choice %j adds app.css and no theme', async (choice) => {
      const d = await dressing({ choice, themes: THEMES, baseLoaded: false, attach });
      const seen = watch(d.ready);
      expect(d.theme).toBeNull();
      expect(hrefs()).toEqual([APP_CSS]);
      expect(links()[0]!.getAttribute('rel')).toBe('stylesheet');
      expect(themeAttr()).toBeNull();
      expect(bars()).toEqual(BEFORE);
      await tick();
      expect(seen.kind).toBe('open');
      send(links()[0]!, 'load');
      await tick();
      expect(seen.kind).toBe('today');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('gives today when app.css fails too', async () => {
      const d = await dressing({ choice: 'quay', themes: THEMES, baseLoaded: false, attach });
      const seen = watch(d.ready);
      send(links()[0]!, 'error');
      await tick();
      expect(seen.kind).toBe('today');
      expect(hrefs()).toEqual([APP_CSS]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('gives today at 4000 ms, not before, when app.css never answers', async () => {
      const d = await dressing({ choice: null, themes: THEMES, baseLoaded: false, attach });
      const seen = watch(d.ready);
      await tick(3999);
      expect(seen.kind).toBe('open');
      await tick(1);
      expect(seen.kind).toBe('today');
      send(links()[0]!, 'load');
      await tick();
      expect(seen.kind).toBe('today');
      expect(hrefs()).toEqual([APP_CSS]);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('the base link while the base sheet is not loaded', () => {
    const waiting = async () => {
      const d = await dressing({ choice: 'harbour', themes: THEMES, baseLoaded: false, attach });
      return watch(d.ready);
    };

    it('is disabled once app.css has loaded, so a late base sheet does not join it', async () => {
      const seen = await waiting();
      await tick();
      expect(base.disabled).not.toBe(true);
      send(links()[0]!, 'load');
      await tick();
      expect(seen.kind).toBe('today');
      expect(base.disabled).toBe(true);
    });

    it('stays as it is when app.css fails', async () => {
      const seen = await waiting();
      send(links()[0]!, 'error');
      await tick();
      expect(seen.kind).toBe('today');
      expect(base.disabled).not.toBe(true);
      expect(base.isConnected).toBe(true);
    });

    it('stays while app.css does not answer, and is disabled by a later load, since the two sheets together draw neither look', async () => {
      const seen = await waiting();
      await tick(4000);
      expect(seen.kind).toBe('today');
      expect(base.disabled).not.toBe(true);
      send(links()[0]!, 'load');
      await tick();
      expect(base.disabled).toBe(true);
    });
  });

  // `moved` is what starts the answer buttons' guard again. Each call notes the page as it was at that moment.
  describe('moved', () => {
    const noting = async (o: Record<string, unknown>) => {
      const calls: { baseOff: boolean; theme: string | null; hrefs: (string | null)[] }[] = [];
      const moved = () => {
        calls.push({ baseOff: base.disabled === true, theme: themeAttr(), hrefs: hrefs() });
      };
      const d = await dressing({ themes: THEMES, attach, ...o, moved });
      return { calls, seen: watch(d.ready) };
    };
    const NOT_LOADED = { choice: 'quay', baseLoaded: false };
    const TODAY = { choice: 'today', baseLoaded: true };
    const THEME = { choice: 'quay', baseLoaded: true };

    it.each([
      ['app.css, the base not loaded', NOT_LOADED, 0, 'load', { baseOff: true, theme: null, hrefs: [APP_CSS] }],
      ['app.css, the base not loaded', NOT_LOADED, 0, 'error', { baseOff: false, theme: null, hrefs: [APP_CSS] }],
      ['app.css, the base not loaded', NOT_LOADED, 4000, 'load', { baseOff: true, theme: null, hrefs: [APP_CSS] }],
      ['app.css, the base not loaded', NOT_LOADED, 4000, 'error', { baseOff: false, theme: null, hrefs: [APP_CSS] }],
      ['app.css, the choice today', TODAY, 0, 'load', { baseOff: true, theme: null, hrefs: [APP_CSS] }],
      ['app.css, the choice today', TODAY, 0, 'error', { baseOff: false, theme: null, hrefs: [] }],
      ['app.css, the choice today', TODAY, 4000, 'load', { baseOff: false, theme: null, hrefs: [] }],
      ['app.css, the choice today', TODAY, 4000, 'error', { baseOff: false, theme: null, hrefs: [] }],
      ['a theme', THEME, 3999, 'load', { baseOff: false, theme: 'quay', hrefs: [sheetOf('quay')] }],
      ['a theme', THEME, 3999, 'error', { baseOff: false, theme: null, hrefs: [] }],
    ] as const)('is called once, after what dress does itself: %s, %j, %i ms, %s', async (_name, o, ms, type, page) => {
      const { calls } = await noting(o);
      const link = links()[0]!;
      await tick(ms);
      expect(calls).toEqual([]);
      send(link, type);
      await tick();
      expect(calls).toEqual([page]);
    });

    it("is called on the base link's own late load and error, while the base is not loaded", async () => {
      const { calls, seen } = await noting(NOT_LOADED);
      await tick(4000);
      expect(seen.kind).toBe('today');
      send(base, 'load');
      await tick();
      expect(calls).toHaveLength(1);
      send(base, 'error');
      await tick();
      expect(calls).toHaveLength(2);
    });

    it.each([
      ['the base not loaded', NOT_LOADED, 'load', 'today'],
      ['the base not loaded', NOT_LOADED, 'error', 'today'],
      ['the choice today', TODAY, 'load', 'today'],
      ['the choice today', TODAY, 'error', 'plain'],
    ] as const)('may throw, and ready still resolves: %s, %j, %s', async (_name, o, type, kind) => {
      const moved = vi.fn(() => {
        throw new Error('moved broke');
      });
      const d = await dressing({ themes: THEMES, attach, ...o, moved });
      const seen = watch(d.ready);
      try {
        send(links()[0]!, type);
      } catch {
        // where the throw ends up is not the point here
      }
      await tick();
      expect(moved).toHaveBeenCalledTimes(1);
      expect(seen.kind).toBe(kind);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('an attach that throws', () => {
    it.each([
      ['today', true, 'plain'],
      ['harbour', false, 'today'],
    ])('choice %s, base loaded %j: ready gives %s and leaves no timer', async (choice, baseLoaded, kind) => {
      const d = await dressing({ choice, themes: THEMES, baseLoaded, attach: throwing });
      const seen = watch(d.ready);
      await tick();
      expect(seen.kind).toBe(kind);
      expect(vi.getTimerCount()).toBe(0);
      expect(base.disabled).not.toBe(true);
    });

    it('leaves a theme off: no attribute, the metas as they were, plain', async () => {
      const d = await dressing({ choice: 'quay', themes: THEMES, baseLoaded: true, attach: throwing });
      const seen = watch(d.ready);
      expect(d.theme).toBeNull();
      expect(themeAttr()).toBeNull();
      expect(bars()).toEqual(BEFORE);
      await tick();
      expect(seen.kind).toBe('plain');
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('hears a theme sheet that fails as it is attached', async () => {
    await dressing({
      choice: 'quay',
      themes: THEMES,
      baseLoaded: true,
      attach: (link: HTMLLinkElement) => {
        attach(link);
        send(link, 'error');
      },
    });
    expect(themeAttr()).toBeNull();
    expect(links()).toEqual([]);
    expect(bars()).toEqual(BEFORE);
  });

  describe('the stored word', () => {
    it.each([
      ['a theme that is not in the list given', 'quay', { choice: 'quay', themes: [THEMES[0]], baseLoaded: true }],
      ['a word nothing knows', 'gone', { themes: THEMES, baseLoaded: true }],
      ['a theme, with the base not loaded', 'quay', { choice: 'quay', themes: THEMES, baseLoaded: false }],
      ['today, with the base not loaded', 'today', { choice: 'today', themes: THEMES, baseLoaded: false }],
    ])('is left as it is: %s', async (_name, word, o) => {
      writeChoice(word, [word]);
      const d = await dressing({ ...o, attach });
      for (const link of links()) send(link, 'error');
      await d.ready;
      expect(readChoice([word])).toBe(word);
    });
  });

  describe('the choice today', () => {
    const chosen = async () => {
      const d = await dressing({ choice: 'today', themes: THEMES, baseLoaded: true, attach });
      return { d, seen: watch(d.ready) };
    };

    it('disables the base sheet only once app.css has loaded', async () => {
      const { d, seen } = await chosen();
      expect(d.theme).toBeNull();
      expect(hrefs()).toEqual([APP_CSS]);
      expect(links()[0]!.getAttribute('rel')).toBe('stylesheet');
      await tick();
      expect(seen.kind).toBe('open');
      expect(base.disabled).not.toBe(true);
      send(links()[0]!, 'load');
      await tick();
      expect(seen.kind).toBe('today');
      expect(base.disabled).toBe(true);
      expect(themeAttr()).toBeNull();
      expect(bars()).toEqual(BEFORE);
      expect(vi.getTimerCount()).toBe(0);
      send(links()[0]!, 'error');
      await tick(4000);
      expect(seen.kind).toBe('today');
      expect(base.disabled).toBe(true);
      expect(hrefs()).toEqual([APP_CSS]);
    });

    it('takes the link out and keeps the base when app.css fails', async () => {
      writeChoice('today', WORDS);
      const { seen } = await chosen();
      const link = links()[0]!;
      send(link, 'error');
      await tick();
      expect(seen.kind).toBe('plain');
      expect(links()).toEqual([]);
      expect(base.disabled).not.toBe(true);
      expect(base.isConnected).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      send(link, 'load');
      await tick();
      expect(base.disabled).not.toBe(true);
      expect(readChoice(WORDS)).toBe('today');
    });

    it('gives plain at 4000 ms, not before, and a later answer changes nothing', async () => {
      const { seen } = await chosen();
      const link = links()[0]!;
      await tick(3999);
      expect(seen.kind).toBe('open');
      expect(hrefs()).toEqual([APP_CSS]);
      await tick(1);
      expect(seen.kind).toBe('plain');
      expect(links()).toEqual([]);
      expect(base.disabled).not.toBe(true);
      send(link, 'load');
      await tick();
      expect(seen.kind).toBe('plain');
      expect(base.disabled).not.toBe(true);
      expect(links()).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('hears a sheet that answers as it is attached', async () => {
      const d = await dressing({
        choice: 'today',
        themes: THEMES,
        baseLoaded: true,
        attach: (link: HTMLLinkElement) => {
          attach(link);
          send(link, 'load');
        },
      });
      const seen = watch(d.ready);
      await tick();
      expect(seen.kind).toBe('today');
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('a theme', () => {
    it.each([
      [DEFAULT_THEME, DEFAULT_THEME],
      ['quay', 'quay'],
      ['gone', DEFAULT_THEME],
      ['../quay', DEFAULT_THEME],
      [null, DEFAULT_THEME],
    ])('the choice %j dresses the page in %s, before its sheet has answered', async (choice, id) => {
      const theme = THEMES.find((t) => t.id === id)!;
      const d = await dressing({ choice, themes: THEMES, baseLoaded: true, attach });
      const seen = watch(d.ready);
      expect(d.theme).toBe(theme);
      expect(themeAttr()).toBe(id);
      expect(hrefs()).toEqual([sheetOf(id)]);
      expect(links()[0]!.getAttribute('rel')).toBe('stylesheet');
      expect(bars()).toEqual([theme.bar.light, theme.bar.dark]);
      await tick();
      expect(seen.kind).toBe('theme');
      expect(vi.getTimerCount()).toBe(1);
      send(links()[0]!, 'load');
      expect(themeAttr()).toBe(id);
      expect(hrefs()).toEqual([sheetOf(id)]);
      expect(bars()).toEqual([theme.bar.light, theme.bar.dark]);
      expect(base.disabled).not.toBe(true);
    });

    it('goes back when its sheet fails, and leaves what was chosen', async () => {
      writeChoice('quay', WORDS);
      const d = await dressing({ choice: 'quay', themes: THEMES, baseLoaded: true, attach });
      const seen = watch(d.ready);
      await tick();
      send(links()[0]!, 'error');
      await tick();
      expect(themeAttr()).toBeNull();
      expect(links()).toEqual([]);
      expect(bars()).toEqual(BEFORE);
      expect(base.disabled).not.toBe(true);
      expect(seen.kind).toBe('theme');
      expect(readChoice(WORDS)).toBe('quay');
    });
  });

  it.each(['harbour', 'gone', null])('with no themes the choice %j does nothing and gives plain', async (choice) => {
    const d = await dressing({ choice, themes: [], baseLoaded: true, attach });
    const seen = watch(d.ready);
    expect(d.theme).toBeNull();
    expect(links()).toEqual([]);
    expect(themeAttr()).toBeNull();
    expect(bars()).toEqual(BEFORE);
    await tick();
    expect(seen.kind).toBe('plain');
    expect(vi.getTimerCount()).toBe(0);
  });

  describe('what it takes when nothing is passed', () => {
    it('reads the stored choice', async () => {
      writeChoice('today');
      const d = await dressing({ themes: THEMES, baseLoaded: true, attach });
      expect(d.theme).toBeNull();
      expect(hrefs()).toEqual([APP_CSS]);
    });

    it('takes a base link without a sheet as not loaded', async () => {
      const d = await dressing({ choice: 'quay', themes: THEMES, attach });
      expect(d.theme).toBeNull();
      expect(hrefs()).toEqual([APP_CSS]);
    });

    it('takes a base link with a sheet as loaded', async () => {
      sheetOn(RULES);
      const d = await dressing({ choice: 'quay', themes: THEMES, attach });
      expect(d.theme).toBe(THEMES[1]);
      expect(hrefs()).toEqual([sheetOf('quay')]);
    });

    it.each([
      ['no rules', EMPTY],
      ['rules that may not be read', BARRED],
    ])('takes a base sheet with %s as not loaded', async (_name, sheet) => {
      sheetOn(sheet);
      const d = await dressing({ choice: 'quay', themes: THEMES, attach });
      expect(d.theme).toBeNull();
      expect(hrefs()).toEqual([APP_CSS]);
    });

    it('takes no base link at all as not loaded', async () => {
      base.remove();
      const d = await dressing({ choice: 'quay', themes: THEMES, attach });
      expect(d.theme).toBeNull();
      expect(hrefs()).toEqual([APP_CSS]);
    });

    it('puts the link in the head', async () => {
      const put = vi.spyOn(document.head, 'append').mockImplementation((...nodes) => holder.append(...nodes));
      await dressing({ choice: 'today', baseLoaded: true });
      expect(put).toHaveBeenCalledTimes(1);
      expect(hrefs()).toEqual([APP_CSS]);
    });
  });
});

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('start.js', () => {
  type Dressed = { theme: unknown; ready: Promise<string> };
  let order: string[];
  let unlock: () => void;
  let openLock: ReturnType<typeof vi.fn>;
  let load: ReturnType<typeof vi.fn>;
  let pageFetch: ReturnType<typeof vi.fn>;
  let appended: Element[];

  beforeEach(() => {
    head();
    vi.resetModules();
    order = [];
    appended = [];
    openLock = vi.fn(() => {
      order.push('openLock');
      return new Promise<void>((resolve) => {
        unlock = resolve;
      });
    });
    load = vi.fn(async () => {
      order.push('load');
    });
    pageFetch = vi.fn(async () => new Response('{}'));
    vi.doMock(LOCK_JS, async (original) => ({ ...(await original<object>()), openLock }));
    vi.doMock(ROUTER_JS, async (original) => ({ ...(await original<object>()), load }));
    vi.doMock(FETCH_JS, async (original) => ({ ...(await original<object>()), pageFetch }));
    vi.spyOn(document.head, 'append').mockImplementation((...nodes) => {
      appended.push(...(nodes as Element[]));
    });
  });
  afterEach(() => {
    for (const path of [DRESS_JS, LOCK_JS, ROUTER_JS, FETCH_JS]) vi.doUnmock(path);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  const start = async () => {
    await import(/* @vite-ignore */ START_JS);
    await settle();
  };
  const dressAs = (dress: () => Dressed) => vi.doMock(DRESS_JS, () => ({ SHEET_WAIT_MS: 4000, dress }));
  const appendedHrefs = () => appended.map((l) => l.getAttribute('href'));
  /** Opens the lock and gives what `load` was called with. */
  const opened = async () => {
    expect(order).toEqual(['openLock']);
    unlock();
    await settle();
    expect(order).toEqual(['openLock', 'load']);
    expect(openLock).toHaveBeenCalledTimes(1);
    return load.mock.calls[0]!;
  };
  const plainLook = async () => ({
    screens: {
      home: (await import(/* @vite-ignore */ HOME_JS)).mountedHome,
      group: (await import(/* @vite-ignore */ AREA_JS)).areaScreen,
      decided: (await import(/* @vite-ignore */ DECIDED_JS)).decidedScreen,
      'decided-item': (await import(/* @vite-ignore */ DECIDED_JS)).decidedItemScreen,
      plan: (await import(/* @vite-ignore */ PLAN_JS)).planScreen,
      // Made anew at each start, so it has no name to be compared with.
      settings: expect.any(Function),
      run: expect.any(Function),
      item: expect.any(Function),
    },
  });

  it('listens for touchstart, passively', async () => {
    const listen = vi.spyOn(document, 'addEventListener');
    dressAs(() => ({ theme: null, ready: Promise.resolve('today') }));
    await start();
    expect(listen).toHaveBeenCalledWith('touchstart', expect.any(Function), { passive: true });
  });

  it.each(['today', 'plain', 'theme'])('dresses, then opens the lock, then loads (%s)', async (kind) => {
    let dressed!: (k: string) => void;
    dressAs(() => {
      order.push('dress');
      return { theme: null, ready: new Promise<string>((r) => (dressed = r)) };
    });
    await start();
    expect(order).toEqual(['dress']);
    dressed(kind);
    await settle();
    expect(order).toEqual(['dress', 'openLock']);
    order.shift();
    const args = await opened();
    expect(args).toHaveLength(4);
    expect(args[1]).toBeUndefined();
    expect(args[2]).toBeUndefined();
    if (kind === 'today') expect(args[3]).toEqual({ screens: {} });
    else {
      const look = await plainLook();
      expect(args[3]).toEqual(look);
      expect(args[3].screens.home).toBe(look.screens.home);
    }
    const init = { method: 'GET' };
    await args[0]('/api/state', init);
    expect(pageFetch.mock.calls).toEqual([['/api/state', init]]);
  });

  it('still opens the lock when both sheets fail: no base, and app.css failing', async () => {
    await start();
    expect(appendedHrefs()).toEqual([APP_CSS]);
    expect(openLock).not.toHaveBeenCalled();
    send(appended[0]!, 'error');
    await settle();
    expect((await opened())[3]).toEqual({ screens: {} });
  });

  it('still opens the lock when app.css never answers', async () => {
    vi.useFakeTimers();
    await import(/* @vite-ignore */ START_JS);
    await tick(3999);
    expect(openLock).not.toHaveBeenCalled();
    await tick(1);
    expect(openLock).toHaveBeenCalledTimes(1);
  });

  const broken = () => {
    throw new Error('dress broke');
  };

  it('opens the lock as today when dress throws, adding app.css where the base is not there', async () => {
    dressAs(broken);
    await start();
    expect(appendedHrefs()).toEqual([APP_CSS]);
    expect(appended[0]!.getAttribute('rel')).toBe('stylesheet');
    expect((await opened())[3]).toEqual({ screens: {} });
  });

  it('opens the lock as today when ready rejects', async () => {
    dressAs(() => ({ theme: null, ready: Promise.reject(new Error('ready broke')) }));
    await start();
    expect(appendedHrefs()).toEqual([APP_CSS]);
    expect((await opened())[3]).toEqual({ screens: {} });
  });

  it('takes data-theme off when dress throws after setting it', async () => {
    sheetOn(RULES);
    dressAs(() => {
      document.documentElement.setAttribute('data-theme', 'quay');
      throw new Error('dress broke');
    });
    await start();
    expect(themeAttr()).toBeNull();
    expect((await opened())[3]).toEqual({ screens: {} });
  });

  it.each([
    ['no rules', EMPTY],
    ['rules that may not be read', BARRED],
  ])('adds app.css when dress throws and the base sheet has %s', async (_name, sheet) => {
    sheetOn(sheet);
    dressAs(broken);
    await start();
    expect(appendedHrefs()).toEqual([APP_CSS]);
    expect((await opened())[3]).toEqual({ screens: {} });
  });

  it('adds nothing when dress throws and the base is there', async () => {
    sheetOn(RULES);
    dressAs(broken);
    await start();
    expect(appendedHrefs()).toEqual([]);
    expect((await opened())[3]).toEqual({ screens: {} });
  });

  describe("a sheet that answers after the lock has opened starts the answer buttons' guard again", () => {
    /** Stands in for the guard's restart from here on: the confirm view set its own while the page loaded. */
    const guard = async () => {
      const restart = vi.fn();
      (await import(/* @vite-ignore */ HELD_JS)).useAboveMoved(restart);
      return restart;
    };

    it.each(['load', 'error'] as const)('app.css, and then the base sheet, with a late %s', async (type) => {
      vi.useFakeTimers();
      await import(/* @vite-ignore */ START_JS);
      await tick(4000);
      unlock();
      await tick();
      expect(order).toEqual(['openLock', 'load']);
      const restart = await guard();
      send(appended[0]!, type);
      await tick();
      expect(restart).toHaveBeenCalledTimes(1);
      send(base, type);
      await tick();
      expect(restart).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['dress throws', 'load', broken],
      ['dress throws', 'error', broken],
      ['ready rejects', 'load', () => ({ theme: null, ready: Promise.reject(new Error('ready broke')) })],
      ['ready rejects', 'error', () => ({ theme: null, ready: Promise.reject(new Error('ready broke')) })],
    ] as [string, 'load' | 'error', () => Dressed][])('the app.css added when %s, with a late %s', async (_name, type, dress) => {
      dressAs(dress);
      await start();
      await opened();
      const restart = await guard();
      send(appended[0]!, type);
      await settle();
      expect(restart).toHaveBeenCalledTimes(1);
    });
  });
});

describe('start-list.js', () => {
  let app: HTMLElement;
  let dressed: (kind: string) => void;
  let dress: ReturnType<typeof vi.fn>;
  let pageFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    head();
    vi.resetModules();
    app = document.createElement('main');
    app.id = 'app';
    document.body.replaceChildren(app);
    dress = vi.fn(() => ({ theme: null, ready: new Promise<string>((r) => (dressed = r)) }));
    pageFetch = vi.fn(async () => new Response(JSON.stringify({ projects: ['alpha', 'beta'] })));
    vi.doMock(DRESS_JS, () => ({ SHEET_WAIT_MS: 4000, dress }));
    vi.doMock(FETCH_JS, async (original) => ({ ...(await original<object>()), pageFetch }));
  });
  afterEach(() => {
    for (const path of [DRESS_JS, FETCH_JS]) vi.doUnmock(path);
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('still draws the projects once when dress throws', async () => {
    dress.mockImplementation(() => {
      throw new Error('dress broke');
    });
    const drawn = vi.spyOn(app, 'replaceChildren');
    await import(/* @vite-ignore */ LIST_START_JS);
    await vi.waitFor(() => expect(app.querySelectorAll('a')).toHaveLength(2));
    await settle();
    expect(dress).toHaveBeenCalledTimes(1);
    expect(app.querySelectorAll('h1')).toHaveLength(1);
    expect(pageFetch).toHaveBeenCalledTimes(1);
    expect(drawn).toHaveBeenCalledTimes(1);
  });

  it('still draws the projects once when ready rejects', async () => {
    dress.mockImplementation(() => ({ theme: null, ready: Promise.reject(new Error('ready broke')) }));
    const drawn = vi.spyOn(app, 'replaceChildren');
    await import(/* @vite-ignore */ LIST_START_JS);
    await vi.waitFor(() => expect(app.querySelectorAll('a')).toHaveLength(2));
    await settle();
    expect(pageFetch).toHaveBeenCalledTimes(1);
    expect(drawn).toHaveBeenCalledTimes(1);
  });

  it('dresses first, then draws the projects once', async () => {
    const drawn = vi.spyOn(app, 'replaceChildren');
    await import(/* @vite-ignore */ LIST_START_JS);
    await settle();
    expect(dress).toHaveBeenCalledTimes(1);
    expect(pageFetch).not.toHaveBeenCalled();
    expect(drawn).not.toHaveBeenCalled();
    dressed('plain');
    await vi.waitFor(() => expect(app.querySelectorAll('a')).toHaveLength(2));
    await settle();
    expect([...app.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/p/alpha/', '/p/beta/']);
    expect(app.querySelectorAll('h1')).toHaveLength(1);
    expect(pageFetch).toHaveBeenCalledTimes(1);
    expect(pageFetch.mock.calls[0]![0]).toBe('/api/projects');
    expect(drawn).toHaveBeenCalledTimes(1);
  });
});
