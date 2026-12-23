// @vitest-environment happy-dom
// Changing the look on a page that already wears one: `worn` and `change` in look/dress.js. happy-dom loads no
// stylesheet, so each sheet's answer is sent to its link by hand, and `engine` gives the links the ways of a browser
// that matter here. Made-up values only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_THEME } from '../public/app/look/themes.js';

// Read by a path in a variable, so that each case fails on its own while an export is missing.
const DRESS_JS = '../public/app/look/dress.js';
const CHOICE_JS = '../public/app/look/choice.js';

const THEMES = [
  { id: DEFAULT_THEME, name: 'Harbour', bar: { light: '#DDEEF0', dark: '#0A1A1C' } },
  { id: 'quay', name: 'Quay', bar: { light: '#F0E8DD', dark: '#1C140A' } },
];
const BEFORE = ['#F2F2F7', '#000000'];
const APP_CSS = '/app.css';
const BASE_CSS = '/app/look/base.css';
const BASE_LINK = 'link[data-look="base"]';
const sheetOf = (id: string) => (id === 'today' ? APP_CSS : `/app/themes/${id}/theme.css`);
const barOf = (id: string) => {
  const { bar } = THEMES.find((t) => t.id === id)!;
  return [bar.light, bar.dark];
};

/** The page in each look, once everything that lost or failed is out of it. */
type Page = { theme: string | null; bars: (string | null)[]; drawn: (string | null)[]; hrefs: (string | null)[]; bases: number };
const themed = (id: string): Page => ({
  theme: id,
  bars: barOf(id),
  drawn: [BASE_CSS, sheetOf(id)],
  hrefs: [BASE_CSS, sheetOf(id)],
  bases: 1,
});
const TODAY: Page = { theme: null, bars: BEFORE, drawn: [APP_CSS], hrefs: [BASE_CSS, APP_CSS], bases: 1 };
const PLAIN: Page = { theme: null, bars: BEFORE, drawn: [BASE_CSS], hrefs: [BASE_CSS], bases: 1 };
/** The same page with these links in it as well, none of them drawn. */
const joined = (was: Page, ...hrefs: string[]): Page => ({ ...was, hrefs: [...was.hrefs, ...hrefs] });

// A fresh module for every case, so none keeps another's memory.
let look: any;

// The page's links stand here, out of the document, where happy-dom fetches nothing.
let holder: HTMLElement;
let base: HTMLLinkElement;
const attach = (link: HTMLLinkElement) => {
  holder.append(link);
};
const links = () => [...holder.querySelectorAll('link')];
const linkTo = (href: string) => links().filter((l) => l.getAttribute('href') === href).at(-1)!;

type Sheet = { cssRules: object[]; media: { mediaText: string } };
type State = { sheet: Sheet | null; off: boolean; answered: boolean; listeners: Set<unknown> };
let states: Map<Element, State>;

/**
 * A link as WebKit and Chromium treat it: no sheet before it has answered, none while it is disabled nor after it is
 * enabled again, and the sheet gone when the `media` attribute changes, since WebKit then fetches it anew.
 */
function engine(link: HTMLLinkElement) {
  const state: State = { sheet: null, off: false, answered: false, listeners: new Set() };
  states.set(link, state);
  Object.defineProperty(link, 'sheet', { configurable: true, get: () => state.sheet });
  Object.defineProperty(link, 'disabled', {
    configurable: true,
    get: () => state.off,
    set: (off: boolean) => {
      state.off = off;
      if (off) state.sheet = null;
    },
  });
  for (const name of ['setAttribute', 'removeAttribute'] as const) {
    const real = (link[name] as (...args: string[]) => void).bind(link);
    link[name] = (...args: string[]) => {
      real(...args);
      if (args[0] === 'media' && holder.contains(link)) state.sheet = null;
    };
  }
  const add = link.addEventListener.bind(link) as (...args: unknown[]) => void;
  const remove = link.removeEventListener.bind(link) as (...args: unknown[]) => void;
  link.addEventListener = (...args: unknown[]) => {
    state.listeners.add(args[1]);
    add(...args);
  };
  link.removeEventListener = (...args: unknown[]) => {
    state.listeners.delete(args[1]);
    remove(...args);
  };
}

/** Called when a sheet is in, before its event, and again after the event. */
let glance = () => {};

const RULES = (): Pick<Sheet, 'cssRules'> => ({ cssRules: [{}] });
const EMPTY = (): Pick<Sheet, 'cssRules'> => ({ cssRules: [] });
const BARRED = (): Pick<Sheet, 'cssRules'> => ({
  get cssRules(): never {
    throw new Error('not yours to read');
  },
});

/** The link answers. With `load` its sheet is there first, and is drawn at once if its `media` lets it. */
function send(link: Element, type: 'load' | 'error', rules = RULES) {
  const state = states.get(link)!;
  state.answered = true;
  const media = { mediaText: link.getAttribute('media') ?? 'all' };
  state.sheet = type === 'load' && !state.off ? (Object.defineProperty(rules(), 'media', { value: media }) as Sheet) : null;
  glance();
  link.dispatchEvent(new Event(type));
  glance();
}

/** The links in the page that have not answered. */
const waiting = () => links().filter((l) => !states.get(l)!.answered);
const loadAll = () => {
  for (const link of waiting()) send(link, 'load');
};

const bars = () =>
  ['light', 'dark'].map((s) => document.querySelector(`meta[name="theme-color"][media="(prefers-color-scheme: ${s})"]`)!.getAttribute('content'));
const drawn = () =>
  links()
    .filter((l) => {
      const { sheet, off } = states.get(l)!;
      return sheet !== null && !off && sheet.media.mediaText !== 'not all';
    })
    .map((l) => l.getAttribute('href'));
const page = (): Page => ({
  theme: document.documentElement.getAttribute('data-theme'),
  bars: bars(),
  drawn: drawn(),
  hrefs: links().map((l) => l.getAttribute('href')),
  bases: holder.querySelectorAll(BASE_LINK).length,
});
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

function head() {
  const metas = ['light', 'dark'].map((scheme, i) => {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    meta.setAttribute('content', BEFORE[i]!);
    meta.setAttribute('media', `(prefers-color-scheme: ${scheme})`);
    return meta;
  });
  document.head.replaceChildren(...metas);
  document.documentElement.removeAttribute('data-theme');
  holder = document.createElement('div');
  states = new Map();
  glance = () => {};

  const create = document.createElement.bind(document) as (tag: string) => HTMLElement;
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const el = create(tag);
    if (tag === 'link') engine(el as HTMLLinkElement);
    return el;
  }) as any);
  // The links are looked for where they stand.
  const query = document.querySelector.bind(document) as (selector: string) => Element | null;
  vi.spyOn(document, 'querySelector').mockImplementation(((selector: string) =>
    selector.startsWith('link') ? holder.querySelector(selector) : query(selector)) as any);

  base = document.createElement('link');
  base.setAttribute('rel', 'stylesheet');
  base.setAttribute('href', BASE_CSS);
  base.setAttribute('data-look', 'base');
  attach(base);
}

/** What a promise has given so far, or 'open' while it has given nothing. */
function watch(p: Promise<unknown>) {
  const seen: { value: unknown } = { value: 'open' };
  void p.then(
    (v) => (seen.value = v),
    () => (seen.value = 'rejected'),
  );
  return seen;
}
const change = (id: string, o: Record<string, unknown> = {}) => watch(look.change(id, { themes: THEMES, attach, ...o }));

/** A page dressed by `dress`, its sheet answered with `load`. */
async function wearing(start: typeof DEFAULT_THEME | 'quay' | 'today' | 'plain') {
  send(base, 'load');
  look.dress({ choice: start, themes: start === 'plain' ? [] : THEMES, baseLoaded: true, attach });
  loadAll();
  await tick();
}

/** The page of a phone on which base.css never arrived. */
async function withoutBase(answer: 'load' | 'error') {
  look.dress({ choice: 'quay', themes: THEMES, baseLoaded: false, attach });
  send(linkTo(APP_CSS), answer);
  await tick();
}

beforeEach(async () => {
  head();
  vi.resetModules();
  vi.useFakeTimers();
  look = await import(/* @vite-ignore */ DRESS_JS);
});
afterEach(() => {
  vi.doUnmock(CHOICE_JS);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('worn, after dress', () => {
  it.each([DEFAULT_THEME, 'quay'] as const)('is the id of the theme %s', async (id) => {
    await wearing(id);
    expect(look.worn()).toBe(id);
  });

  it('is the theme that dress fell back to, not the word it was given', async () => {
    look.dress({ choice: 'gone', themes: THEMES, baseLoaded: true, attach });
    expect(look.worn()).toBe(DEFAULT_THEME);
  });

  it('is today once app.css has loaded', async () => {
    await wearing('today');
    expect(look.worn()).toBe('today');
  });

  it('is null for the plain look', async () => {
    await wearing('plain');
    expect(look.worn()).toBeNull();
  });

  it('is null when app.css failed for the choice today', async () => {
    send(base, 'load');
    look.dress({ choice: 'today', themes: THEMES, baseLoaded: true, attach });
    send(linkTo(APP_CSS), 'error');
    await tick();
    expect(look.worn()).toBeNull();
  });

  it('is null when the theme sheet could not be attached', async () => {
    look.dress({
      choice: 'quay',
      themes: THEMES,
      baseLoaded: true,
      attach: () => {
        throw new Error('attach broke');
      },
    });
    expect(look.worn()).toBeNull();
  });

  it('is null after the worn theme sheet failed and was taken off', async () => {
    look.dress({ choice: 'quay', themes: THEMES, baseLoaded: true, attach });
    send(linkTo(sheetOf('quay')), 'error');
    expect(look.worn()).toBeNull();
  });

  it.each(['load', 'error'] as const)('is today while base.css never loaded, app.css answering with %s', async (answer) => {
    await withoutBase(answer);
    expect(look.worn()).toBe('today');
  });
});

describe('a theme worn from the start whose sheet never answers', () => {
  const started = () => {
    send(base, 'load');
    const moved = vi.fn();
    look.dress({ choice: 'quay', themes: THEMES, baseLoaded: true, attach, moved });
    return { moved, link: linkTo(sheetOf('quay')) };
  };

  it.each(['load', 'error'] as const)('is given up at 4000 ms, not before, and a late %s changes nothing', async (late) => {
    const { moved, link } = started();
    await tick(3999);
    expect(look.worn()).toBe('quay');
    expect(moved).not.toHaveBeenCalled();
    await tick(1);
    expect(look.worn()).toBeNull();
    expect(page()).toEqual(PLAIN);
    expect(moved).toHaveBeenCalledTimes(1);
    send(link, late);
    await tick();
    expect(page()).toEqual(PLAIN);
    expect(moved).toHaveBeenCalledTimes(1);
  });

  it('stays when it answers at 3999 ms, and leaves no timer', async () => {
    const { moved, link } = started();
    await tick(3999);
    send(link, 'load');
    expect(vi.getTimerCount()).toBe(0);
    await tick(4000);
    expect(look.worn()).toBe('quay');
    expect(page()).toEqual(themed('quay'));
    expect(moved).toHaveBeenCalledTimes(1);
  });

  it('takes nothing off when another look is worn by then', async () => {
    started();
    const seen = change(DEFAULT_THEME);
    send(linkTo(sheetOf(DEFAULT_THEME)), 'load');
    await tick(4000);
    expect(seen.value).toBe(true);
    expect(look.worn()).toBe(DEFAULT_THEME);
    expect(page()).toEqual(themed(DEFAULT_THEME));
  });
});

describe("whether dress was asked for today's look over its base", () => {
  it.each([
    ['today, with the base', 'today', true, true],
    ['a theme', 'quay', true, false],
    ['nothing stored', null, true, false],
    ['today, without the base', 'today', false, false],
  ] as const)('is said in what it gives: %s', (_name, choice, baseLoaded, asked) => {
    expect(look.dress({ choice, themes: THEMES, baseLoaded, attach }).today === true).toBe(asked);
  });
});

describe('change that swaps', () => {
  it.each([
    [DEFAULT_THEME, 'quay', themed(DEFAULT_THEME), themed('quay'), [sheetOf('quay')]],
    ['quay', 'today', themed('quay'), TODAY, [APP_CSS]],
    ['today', DEFAULT_THEME, TODAY, themed(DEFAULT_THEME), [BASE_CSS, sheetOf(DEFAULT_THEME)]],
    ['plain', 'quay', PLAIN, themed('quay'), [sheetOf('quay')]],
    ['plain', 'today', PLAIN, TODAY, [APP_CSS]],
  ] as const)('from %s to %s: nothing until every sheet has loaded, then all of it, and moved once', async (from, to, was, now, hrefs) => {
    await wearing(from);
    expect(page()).toEqual(was);
    const wornBefore = look.worn();
    const calls: unknown[] = [];
    const seen = change(to, { moved: () => calls.push(page()) });
    const sheets = waiting();
    expect(sheets.map((l) => l.getAttribute('href'))).toEqual(hrefs);
    expect(sheets.map((l) => l.getAttribute('rel'))).toEqual(hrefs.map(() => 'stylesheet'));
    expect(sheets.map((l) => l.getAttribute('media'))).toEqual(hrefs.map(() => 'not all'));
    await tick(3999);
    for (const sheet of sheets) {
      expect(seen.value).toBe('open');
      expect(page()).toEqual(joined(was, ...hrefs));
      expect(look.worn()).toBe(wornBefore);
      expect(calls).toEqual([]);
      send(sheet, 'load');
      await tick();
    }
    expect(seen.value).toBe(true);
    expect(page()).toEqual(now);
    expect(look.worn()).toBe(to);
    expect(calls).toEqual([now]);
    expect(vi.getTimerCount()).toBe(0);
    expect(sheets.map((l) => states.get(l)!.listeners.size)).toEqual(hrefs.map(() => 0));
  });

  it('keeps the bar colours of the start page over many changes', async () => {
    await wearing('quay');
    for (const id of [DEFAULT_THEME, 'quay', 'today', DEFAULT_THEME, 'today']) {
      const seen = change(id);
      loadAll();
      await tick();
      expect(seen.value).toBe(true);
      expect(page()).toEqual(id === 'today' ? TODAY : themed(id));
    }
  });

  it.each(['quay', 'today'] as const)('from %s, hears a sheet that answers as it is attached', async (from) => {
    await wearing(from);
    const seen = change(DEFAULT_THEME, {
      attach: (link: HTMLLinkElement) => {
        attach(link);
        send(link, 'load');
      },
    });
    await tick();
    expect(seen.value).toBe(true);
    expect(page()).toEqual(themed(DEFAULT_THEME));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stands when moved throws', async () => {
    await wearing('quay');
    const moved = vi.fn(() => {
      throw new Error('moved broke');
    });
    const seen = change(DEFAULT_THEME, { moved });
    loadAll();
    await tick();
    expect(moved).toHaveBeenCalledTimes(1);
    expect(seen.value).toBe(true);
    expect(page()).toEqual(themed(DEFAULT_THEME));
    expect(look.worn()).toBe(DEFAULT_THEME);
  });

  it('may be asked for another look from inside moved, and still gives true', async () => {
    await wearing('quay');
    let second = { value: 'not asked' as unknown };
    const first = change('today', {
      moved: () => {
        second = change(DEFAULT_THEME);
      },
    });
    loadAll();
    await tick();
    expect(first.value).toBe(true);
    expect(second.value).toBe('open');
    expect(page()).toEqual(joined(TODAY, BASE_CSS, sheetOf(DEFAULT_THEME)));
    loadAll();
    await tick();
    expect(second.value).toBe(true);
    expect(page()).toEqual(themed(DEFAULT_THEME));
    expect(look.worn()).toBe(DEFAULT_THEME);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('takes the list THEMES, which has none yet, and puts the link in the head when nothing is passed', async () => {
    await wearing('plain');
    const put = vi.spyOn(document.head, 'append').mockImplementation((...nodes) => holder.append(...nodes));
    const theme = watch(look.change(DEFAULT_THEME));
    await tick();
    expect(theme.value).toBe(false);
    expect(put).not.toHaveBeenCalled();
    const today = watch(look.change('today'));
    expect(put).toHaveBeenCalledTimes(1);
    loadAll();
    await tick();
    expect(today.value).toBe(true);
    expect(page()).toEqual(TODAY);
  });

  it('reads no stored choice and writes none', async () => {
    const readChoice = vi.fn(() => null);
    const writeChoice = vi.fn(() => true);
    vi.resetModules();
    vi.doMock(CHOICE_JS, () => ({ readChoice, writeChoice }));
    look = await import(/* @vite-ignore */ DRESS_JS);
    await wearing('quay');
    for (const id of [DEFAULT_THEME, 'today', 'quay']) {
      const seen = change(id);
      loadAll();
      await tick();
      expect(seen.value).toBe(true);
    }
    expect(readChoice).not.toHaveBeenCalled();
    expect(writeChoice).not.toHaveBeenCalled();
  });
});

describe('what is drawn at every moment', () => {
  it('is one whole look: app.css alone, or base.css and the sheet of the theme on the page', async () => {
    await wearing('quay');
    const moments: { theme: string | null; drawn: (string | null)[] }[] = [];
    const note = () => {
      const { theme, drawn } = page();
      moments.push({ theme, drawn });
    };
    glance = note;
    const go = async (id: string, answer: () => void, result: boolean) => {
      const before = moments.length;
      const seen = change(id, { moved: note });
      note();
      answer();
      await tick(4001);
      note();
      expect(seen.value).toBe(result);
      expect(moments.length).toBeGreaterThan(before + 2);
    };
    const backwards = () => {
      for (const link of waiting().reverse()) send(link, 'load');
    };
    await go('today', loadAll, true);
    await go(DEFAULT_THEME, loadAll, true);
    await go('today', () => send(waiting()[0]!, 'error'), false);
    await go('today', loadAll, true);
    await go('quay', () => send(waiting()[0]!, 'load'), false);
    await go('quay', () => send(waiting()[1]!, 'load'), false);
    await go('quay', backwards, true);
    await go(DEFAULT_THEME, loadAll, true);
    for (const { theme, drawn } of moments) {
      expect(drawn).toEqual(theme === null ? [APP_CSS] : [BASE_CSS, sheetOf(theme)]);
    }
  });
});

describe('change that gives false, with nothing changed', () => {
  const CASES = [
    [DEFAULT_THEME, 'quay', themed(DEFAULT_THEME)],
    ['quay', 'today', themed('quay')],
    ['today', DEFAULT_THEME, TODAY],
  ] as const;

  it.each(CASES)('%s to %s, the sheet failing', async (from, to, was) => {
    await wearing(from);
    const moved = vi.fn();
    const seen = change(to, { moved });
    const sheet = linkTo(sheetOf(to));
    send(sheet, 'error');
    await tick();
    expect(seen.value).toBe(false);
    expect(page()).toEqual(was);
    send(sheet, 'load');
    await tick();
    expect(page()).toEqual(was);
    expect(look.worn()).toBe(from);
    expect(moved).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(CASES)('%s to %s, no answer by 4001 ms', async (from, to, was) => {
    await wearing(from);
    const moved = vi.fn();
    const seen = change(to, { moved });
    const sheet = linkTo(sheetOf(to));
    await tick(3999);
    expect(seen.value).toBe('open');
    await tick(2);
    expect(seen.value).toBe(false);
    expect(page()).toEqual(was);
    for (const type of ['load', 'error'] as const) send(sheet, type);
    await tick();
    expect(page()).toEqual(was);
    expect(look.worn()).toBe(from);
    expect(moved).not.toHaveBeenCalled();
  });

  it.each(CASES)('%s to %s, an attach that throws', async (from, to, was) => {
    await wearing(from);
    const moved = vi.fn();
    const seen = change(to, {
      moved,
      attach: () => {
        throw new Error('attach broke');
      },
    });
    await tick();
    expect(seen.value).toBe(false);
    expect(page()).toEqual(was);
    expect(look.worn()).toBe(from);
    expect(moved).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(
    CASES.flatMap(([from, to, was]) => [
      [from, to, 'no rule', EMPTY, was] as const,
      [from, to, 'rules that may not be read', BARRED, was] as const,
    ]),
  )('%s to %s, a sheet with %s', async (from, to, _name, rules, was) => {
    await wearing(from);
    const moved = vi.fn();
    const seen = change(to, { moved });
    const sheet = linkTo(sheetOf(to));
    for (const link of waiting()) send(link, 'load', link === sheet ? rules : RULES);
    await tick();
    expect(seen.value).toBe(false);
    expect(page()).toEqual(was);
    expect(look.worn()).toBe(from);
    expect(moved).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(CASES)('%s to %s, a sheet that cannot be shown', async (from, to, was) => {
    await wearing(from);
    const moved = vi.fn();
    const seen = change(to, { moved });
    const sheet = linkTo(sheetOf(to));
    // The last to answer. Its sheet lets its media be read, not set.
    const others = waiting().filter((l) => l !== sheet);
    for (const link of others) send(link, 'load');
    const state = states.get(sheet)!;
    state.answered = true;
    state.sheet = {
      ...RULES(),
      media: {
        get mediaText() {
          return 'not all';
        },
        set mediaText(_text: string) {
          throw new Error('show broke');
        },
      },
    } as Sheet;
    sheet.dispatchEvent(new Event('load'));
    await tick();
    expect(seen.value).toBe(false);
    expect(page()).toEqual(was);
    expect(look.worn()).toBe(from);
    expect(moved).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['gone', '../quay', '', 'QUAY', 'quay ', 'Today'])('the unknown id %j, with no falling back to the default theme', async (id) => {
    await wearing('quay');
    const moved = vi.fn();
    const attached = vi.fn(attach);
    const seen = change(id, { moved, attach: attached });
    await tick();
    expect(seen.value).toBe(false);
    expect(attached).not.toHaveBeenCalled();
    expect(page()).toEqual(themed('quay'));
    expect(look.worn()).toBe('quay');
    expect(moved).not.toHaveBeenCalled();
  });
});

describe('asking for the look already worn', () => {
  it.each([
    ['quay', themed('quay')],
    ['today', TODAY],
  ] as const)('gives true for %s, attaches nothing and calls no moved', async (id, was) => {
    await wearing(id);
    const moved = vi.fn();
    const attached = vi.fn(attach);
    const seen = change(id, { moved, attach: attached });
    await tick();
    expect(seen.value).toBe(true);
    expect(attached).not.toHaveBeenCalled();
    expect(moved).not.toHaveBeenCalled();
    expect(page()).toEqual(was);
    expect(look.worn()).toBe(id);
  });

  it('still counts as the later call: the one waiting gives false and its sheet goes', async () => {
    await wearing('quay');
    const moved = vi.fn();
    const first = change(DEFAULT_THEME, { moved });
    const sheet = linkTo(sheetOf(DEFAULT_THEME));
    const second = change('quay', { moved });
    send(sheet, 'load');
    await tick();
    expect(first.value).toBe(false);
    expect(second.value).toBe(true);
    expect(page()).toEqual(themed('quay'));
    expect(look.worn()).toBe('quay');
    expect(moved).not.toHaveBeenCalled();
  });
});

describe('a later call wins over one still waiting', () => {
  it.each(['load', 'error'] as const)('the second fast: it is worn, and the first one late %s changes nothing', async (late) => {
    await wearing('quay');
    const movedFirst = vi.fn();
    const movedSecond = vi.fn();
    const first = change(DEFAULT_THEME, { moved: movedFirst });
    const slow = linkTo(sheetOf(DEFAULT_THEME));
    const second = change('today', { moved: movedSecond });
    send(linkTo(APP_CSS), 'load');
    await tick();
    expect(second.value).toBe(true);
    send(slow, late);
    await tick();
    expect(first.value).toBe(false);
    expect(page()).toEqual(TODAY);
    expect(look.worn()).toBe('today');
    expect(movedFirst).not.toHaveBeenCalled();
    expect(movedSecond).toHaveBeenCalledTimes(1);
  });

  it('the first answering before the second: the first still changes nothing', async () => {
    await wearing('today');
    const moved = vi.fn();
    const first = change(DEFAULT_THEME, { moved });
    const slow = waiting();
    const second = change('quay', { moved });
    for (const link of slow) send(link, 'load');
    await tick();
    expect(first.value).toBe(false);
    expect(second.value).toBe('open');
    expect(page()).toEqual(joined(TODAY, BASE_CSS, sheetOf('quay')));
    expect(moved).not.toHaveBeenCalled();
    loadAll();
    await tick();
    expect(second.value).toBe(true);
    expect(page()).toEqual(themed('quay'));
    expect(moved).toHaveBeenCalledTimes(1);
  });

  it('the second failing: the first is lost all the same', async () => {
    await wearing('quay');
    const first = change(DEFAULT_THEME);
    const slow = linkTo(sheetOf(DEFAULT_THEME));
    const second = change('today');
    send(linkTo(APP_CSS), 'error');
    send(slow, 'load');
    await tick();
    expect(first.value).toBe(false);
    expect(second.value).toBe(false);
    expect(page()).toEqual(themed('quay'));
    expect(look.worn()).toBe('quay');
  });

  it('for the same theme twice: the first gives false and one sheet of it is worn', async () => {
    await wearing('quay');
    const moved = vi.fn();
    const first = change(DEFAULT_THEME, { moved });
    const slow = linkTo(sheetOf(DEFAULT_THEME));
    const second = change(DEFAULT_THEME, { moved });
    const fast = linkTo(sheetOf(DEFAULT_THEME));
    expect(fast).not.toBe(slow);
    send(fast, 'load');
    send(slow, 'error');
    await tick();
    expect(first.value).toBe(false);
    expect(second.value).toBe(true);
    expect(page()).toEqual(themed(DEFAULT_THEME));
    expect(moved).toHaveBeenCalledTimes(1);
  });

  it('leaves no timer of the call that lost, from the moment it lost', async () => {
    await wearing('quay');
    const first = change(DEFAULT_THEME);
    expect(vi.getTimerCount()).toBe(1);
    const second = change('today');
    expect(vi.getTimerCount()).toBe(1);
    const third = change('gone');
    expect(vi.getTimerCount()).toBe(0);
    await tick();
    expect([first.value, second.value, third.value]).toEqual([false, false, false]);
    expect(page()).toEqual(themed('quay'));
  });
});

describe('the sheet of the look that was worn before', () => {
  it('does not take the new attribute or bar colours with a late error', async () => {
    await wearing('quay');
    const old = linkTo(sheetOf('quay'));
    const seen = change(DEFAULT_THEME);
    send(linkTo(sheetOf(DEFAULT_THEME)), 'load');
    await tick();
    expect(seen.value).toBe(true);
    send(old, 'error');
    await tick();
    expect(page()).toEqual(themed(DEFAULT_THEME));
    expect(look.worn()).toBe(DEFAULT_THEME);
  });

  it.each([
    ['load', true, themed(DEFAULT_THEME), DEFAULT_THEME],
    ['error', false, PLAIN, null],
  ] as const)('failing while the next is waiting is taken off; the next then answers with %s', async (answer, result, now, worn) => {
    send(base, 'load');
    look.dress({ choice: 'quay', themes: THEMES, baseLoaded: true, attach });
    const old = linkTo(sheetOf('quay'));
    const seen = change(DEFAULT_THEME);
    send(old, 'error');
    await tick();
    expect(look.worn()).toBeNull();
    send(linkTo(sheetOf(DEFAULT_THEME)), answer);
    await tick();
    expect(seen.value).toBe(result);
    expect(page()).toEqual(now);
    expect(look.worn()).toBe(worn);
  });
});

describe('from today to a theme, where base.css comes in anew', () => {
  const BOTH = joined(TODAY, BASE_CSS, sheetOf(DEFAULT_THEME));

  it.each([
    ['base.css', 0],
    ["the theme's sheet", 1],
  ] as const)('changes nothing drawn after %s alone, and swaps all at once after both', async (_name, first) => {
    await wearing('today');
    const calls: unknown[] = [];
    const seen = change(DEFAULT_THEME, { moved: () => calls.push(page()) });
    const sheets = waiting();
    expect(sheets).toHaveLength(2);
    send(sheets[first]!, 'load');
    await tick();
    expect(seen.value).toBe('open');
    expect(page()).toEqual(BOTH);
    expect(look.worn()).toBe('today');
    expect(calls).toEqual([]);
    send(sheets[1 - first]!, 'load');
    await tick();
    expect(seen.value).toBe(true);
    expect(page()).toEqual(themed(DEFAULT_THEME));
    expect(calls).toEqual([themed(DEFAULT_THEME)]);
    expect(look.worn()).toBe(DEFAULT_THEME);
    expect(links()).toEqual(sheets);
    expect(sheets.map((l) => l.getAttribute('data-look'))).toEqual(['base', null]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['fails', (link: Element) => send(link, 'error')],
    ['has no rule', (link: Element) => send(link, 'load', EMPTY)],
    ['has rules that may not be read', (link: Element) => send(link, 'load', BARRED)],
  ] as const)('gives false when base.css %s, and the next change to a theme works', async (_name, answer) => {
    await wearing('today');
    const moved = vi.fn();
    const seen = change(DEFAULT_THEME, { moved });
    const [freshBase, sheet] = waiting();
    send(sheet!, 'load');
    await tick();
    answer(freshBase!);
    await tick();
    expect(seen.value).toBe(false);
    expect(page()).toEqual(TODAY);
    expect(look.worn()).toBe('today');
    expect(moved).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    const next = change(DEFAULT_THEME, { moved });
    loadAll();
    await tick();
    expect(next.value).toBe(true);
    expect(page()).toEqual(themed(DEFAULT_THEME));
    expect(moved).toHaveBeenCalledTimes(1);
  });

  it('gives false when base.css is not there 4001 ms after the call, and the next change to a theme works', async () => {
    await wearing('today');
    const moved = vi.fn();
    const seen = change(DEFAULT_THEME, { moved });
    const [freshBase, sheet] = waiting();
    await tick(3000);
    send(sheet!, 'load');
    await tick(999);
    expect(seen.value).toBe('open');
    await tick(2);
    expect(seen.value).toBe(false);
    expect(page()).toEqual(TODAY);
    send(freshBase!, 'load');
    await tick();
    expect(page()).toEqual(TODAY);
    expect(look.worn()).toBe('today');
    expect(moved).not.toHaveBeenCalled();
    const next = change('quay');
    loadAll();
    await tick();
    expect(next.value).toBe(true);
    expect(page()).toEqual(themed('quay'));
  });

  it('gives false when a later call for today wins while it waits', async () => {
    await wearing('today');
    const moved = vi.fn();
    const first = change(DEFAULT_THEME, { moved });
    const [freshBase, sheet] = waiting();
    send(sheet!, 'load');
    await tick();
    const second = change('today', { moved });
    await tick();
    expect(first.value).toBe(false);
    expect(second.value).toBe(true);
    expect(page()).toEqual(TODAY);
    send(freshBase!, 'load');
    await tick();
    expect(page()).toEqual(TODAY);
    expect(look.worn()).toBe('today');
    expect(moved).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('wears the second theme when it is asked for before the first is there', async () => {
    await wearing('today');
    const first = change(DEFAULT_THEME);
    const lost = waiting();
    send(lost[0]!, 'load');
    const second = change('quay');
    loadAll();
    await tick();
    expect(first.value).toBe(false);
    expect(second.value).toBe(true);
    expect(page()).toEqual(themed('quay'));
    expect(links().filter((l) => lost.includes(l))).toEqual([]);
    expect(look.worn()).toBe('quay');
  });

  it('works each time: today, a theme, today, a theme', async () => {
    await wearing('today');
    for (const id of [DEFAULT_THEME, 'today', 'quay', 'today', DEFAULT_THEME]) {
      const seen = change(id);
      loadAll();
      await tick();
      expect(seen.value).toBe(true);
      expect(page()).toEqual(id === 'today' ? TODAY : themed(id));
      expect(look.worn()).toBe(id);
    }
  });

  it('takes the first link out again when the second cannot be attached', async () => {
    await wearing('today');
    let times = 0;
    const seen = change(DEFAULT_THEME, {
      attach: (link: HTMLLinkElement) => {
        times += 1;
        if (times === 2) throw new Error('attach broke');
        attach(link);
      },
    });
    await tick();
    expect(times).toBe(2);
    expect(seen.value).toBe(false);
    expect(page()).toEqual(TODAY);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives false and attaches nothing when the base link has no href', async () => {
    await wearing('today');
    base.removeAttribute('href');
    const attached = vi.fn(attach);
    const seen = change(DEFAULT_THEME, { attach: attached });
    await tick();
    expect(seen.value).toBe(false);
    expect(attached).not.toHaveBeenCalled();
    expect(page()).toEqual({ ...TODAY, hrefs: [null, APP_CSS] });
    expect(look.worn()).toBe('today');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('while base.css never loaded', () => {
  it('gives true for today and attaches nothing', async () => {
    await withoutBase('load');
    const attached = vi.fn(attach);
    const moved = vi.fn();
    const seen = change('today', { attach: attached, moved });
    await tick();
    expect(seen.value).toBe(true);
    expect(attached).not.toHaveBeenCalled();
    expect(moved).not.toHaveBeenCalled();
    expect(page()).toEqual(TODAY);
  });

  it.each([DEFAULT_THEME, 'quay'])('gives false for the theme %s and attaches nothing', async (id) => {
    await withoutBase('load');
    const attached = vi.fn(attach);
    const moved = vi.fn();
    const seen = change(id, { attach: attached, moved });
    await tick();
    expect(seen.value).toBe(false);
    expect(attached).not.toHaveBeenCalled();
    expect(moved).not.toHaveBeenCalled();
    expect(page()).toEqual(TODAY);
    expect(look.worn()).toBe('today');
  });
});
