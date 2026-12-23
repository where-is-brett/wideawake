// @vitest-environment happy-dom
// A look's Settings page (look/settings.js) with the choice of the look, and the change of look as look/start.js wires it.
// happy-dom loads no stylesheet, so each sheet's answer is sent to its link by hand. Made-up themes and values only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { answeringState, fakeDeps } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';
import { rulesOf } from './css-rules.ts';
import { h } from '../public/app/h.js';

// Read by a path in a variable, so that each case fails on its own while a module is missing.
const SETTINGS_JS = '../public/app/look/settings.js';
const START_JS = '../public/app/look/start.js';
const HOME_JS = '../public/app/look/home.js';
const DRESS_JS = '../public/app/look/dress.js';
const THEMES_JS = '../public/app/look/themes.js';
const LOCK_JS = '../public/app/lock.js';
const ROUTER_JS = '../public/app/router.js';
const FETCH_JS = '../public/app/page-fetch.js';
const TODAY_SETTINGS_JS = '../public/app/view-settings.js';
const VIEW_HOME_JS = '../public/app/view-home.js';
const CONFIRM_JS = '../public/app/view-confirm.js';
const CARD_SLOT_JS = '../public/app/slots/card.js';
const SESSION_SLOT_JS = '../public/app/slots/session.js';

// A session laid over the real key, as in polish-moved.test.ts. With none, Settings has no Lock.
const ov = vi.hoisted(() => ({ current: null as unknown, keyAt: null as string | null }));
vi.mock('../public/app/visit-key.js', async (original) => {
  const actual = await original<typeof import('../public/app/visit-key.js')>();
  return {
    ...actual,
    VisitKey: Object.freeze({ ...actual.VisitKey, current: () => ov.current }),
    keyAtStart: () => ov.keyAt,
  };
});

const bar = { light: '#DDEEF0', dark: '#0A1A1C' };
const HARBOUR = { id: 'harbour', name: 'Harbour', bar };
const PATH = { id: 'path', name: 'Path', bar };
const QUAY = { id: 'quay', name: 'Quay', bar };
const THREE = [HARBOUR, PATH, QUAY];
const TODAY_NAME = "Today's look";
const NAMES = [...THREE.map(({ id, name }) => ({ id, name })), { id: 'today', name: TODAY_NAME }];
const APP_CSS = '/app.css';
const BASE_CSS = '/app/look/base.css';
const sheetOf = (id: string) => `/app/themes/${id}/theme.css`;
const PATH_FAILED = 'Path could not be loaded. Harbour stays.';
const BASE_LINK = 'link[data-look="base"]';

const NOW = new Date('2026-12-02T22:00:00Z');
const FRESH = '2026-12-02T21:30:00Z';
const UNTIL = '2026-12-02T23:30:00Z';
const SESSION = { session: 's-open', mode: 'on' as const, from: '2026-12-02T21:00:00Z', until: UNTIL };

const usage = (allowance: object | null) => ({ weekStart: '2026-11-30', byModel: [], outputByDay: [], byPlace: [], allowance });
const MAC = { seenAt: '2026-12-02T21:59:00Z', wake: 'on' };
const stateOf = (over: Record<string, unknown> = {}, display: Record<string, unknown> = {}): any => ({
  me: { label: 'Me', owner: true },
  chat: false,
  display: { ...exampleDisplayV2, built: { ...exampleDisplayV2.built, at: FRESH }, usage: usage({ usedPercent: 42 }), ...display },
  receivedAt: FRESH,
  holds: [] as string[],
  previousVisit: null,
  chats: {},
  mac: MAC,
  ...over,
});

const row = (setting: string, text: string) =>
  h('div', { class: 'role-row', 'data-setting': setting }, h('span', { class: 'row-label' }, text));
/** The slots' rows as they come, not in the order they are drawn. */
const slotRows = () => [row('other', 'Undo wait'), row('key', 'Answer key'), row('face-id', 'Face ID check')];

const app = () => document.getElementById('app')!;
const settle = async () => {
  for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0);
  await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0);
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
};
/** happy-dom fires hashchange from its own timer, which the fake clock does not hold: this waits for it. */
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const moved = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
  location.hash = hash;
  await moved;
  await settle();
};

// ------------------------------------------------------------------------------------------------ reading the page

const page = () => app().querySelector<HTMLElement>('[data-screen="settings"]')!;
const headingsOf = (root: Element) => [...root.querySelectorAll('h2')].map((x) => x.textContent);
const headingOf = (root: Element, name: string) => [...root.querySelectorAll('h2')].find((x) => x.textContent === name) ?? null;
/** A section is its heading and the card right after it, as today's sections are. */
const cardOf = (root: Element, name: string) => {
  const title = headingOf(root, name);
  expect(title, `the heading ${name}`).not.toBeNull();
  expect(title!.matches('.section-title'), `${name} is a section title`).toBe(true);
  const card = title!.nextElementSibling as HTMLElement;
  expect(card.matches('.card.rows'), `the card under ${name}`).toBe(true);
  return card;
};
const looks = () => [...cardOf(page(), 'Look').querySelectorAll<HTMLButtonElement>('button')];
/** A row's name is its first part: a span with no class. */
const nameOf = (b: Element) => b.firstElementChild?.textContent;
/** The mark today's screens put on what is chosen. */
const TICK = '✓';
const lookNames = () => looks().map(nameOf);
const look = (name: string) => {
  const found = looks().find((b) => nameOf(b) === name);
  expect(found, `the row ${name}`).toBeTruthy();
  return found!;
};
const tap = async (name: string) => {
  look(name).click();
  await settle();
};
const ticked = () => looks().filter((b) => b.getAttribute('aria-pressed') === 'true').map(nameOf);
const withTick = () => looks().filter((b) => b.querySelector('.row-value')?.textContent === TICK).map(nameOf);
const loading = () => looks().filter((b) => b.textContent!.includes('Loading')).map(nameOf);
const status = () => {
  const all = page().querySelectorAll('[role="status"]');
  expect(all, 'one status line').toHaveLength(1);
  return all[0]!;
};

// ------------------------------------------------------------------------------------------------ around each case

const added: [EventTarget, string, any][] = [];
/** The hashchange listeners that are on the window now. */
let hashListeners: Set<unknown>;

beforeEach(() => {
  vi.resetModules();
  hashListeners = new Set();
  for (const target of [window, document] as EventTarget[]) {
    const real = target.addEventListener.bind(target);
    const realRemove = target.removeEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) added.push([target, type, fn]);
      if (type === 'hashchange' && !o?.once) hashListeners.add(fn);
      real(type, fn, o);
    }) as never);
    vi.spyOn(target, 'removeEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (type === 'hashchange') hashListeners.delete(fn);
      realRemove(type, fn, o);
    }) as never);
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  localStorage.clear();
  ov.current = null;
  ov.keyAt = null;
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
});
afterEach(() => {
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  for (const path of [THEMES_JS, DRESS_JS, LOCK_JS, ROUTER_JS, FETCH_JS]) vi.doUnmock(path);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.documentElement.removeAttribute('data-theme');
  localStorage.clear();
});

// ------------------------------------------------------------------------------------------------ the screen alone

type Name = { id: string; name: string };

/** The screen with a made-up `worn` and `pick`, drawn into the page. Each `pick` waits until the case settles it. */
async function screen(o: { names?: Name[]; worn?: string | null; state?: any; rows?: () => Node[] } = {}) {
  location.hash = '#/settings';
  const mod = await import(/* @vite-ignore */ SETTINGS_JS);
  expect(typeof mod.settingsScreen, 'settingsScreen of look/settings.js').toBe('function');
  const s = {
    worn: o.worn === undefined ? 'harbour' : o.worn,
    state: o.state ?? stateOf(),
    picks: [] as { id: string; end: (ok: boolean) => Promise<void> }[],
    pick: vi.fn((id: string) => {
      let done!: (ok: boolean) => void;
      const given = new Promise<boolean>((r) => (done = r));
      s.picks.push({
        id,
        end: async (ok) => {
          done(ok);
          await settle();
        },
      });
      return given;
    }),
    draw: () => {},
  };
  const make = mod.settingsScreen({ names: o.names ?? NAMES, worn: () => s.worn, pick: s.pick });
  expect(typeof make, 'what settingsScreen gives').toBe('function');
  s.draw = () => {
    const ctx = { now: new Date(), arg: null, item: null, entries: [], rows: (o.rows ?? slotRows)(), act: {} };
    const node = make(s.state, ctx);
    expect(node).toBeInstanceOf(Node);
    app().replaceChildren(node);
  };
  s.draw();
  return s;
}

/** Today's page of the same state and rows. */
const todays = async (state: any, rows: Node[]) =>
  (await import(/* @vite-ignore */ TODAY_SETTINGS_JS)).renderSettings(state, rows, new Date()) as HTMLElement;

/** The page with the look's own sections taken out again. */
function withoutNew(root: HTMLElement) {
  const copy = root.cloneNode(true) as HTMLElement;
  for (const name of ['Look', 'This Mac', 'Tokens']) {
    const title = headingOf(copy, name);
    if (title === null) continue;
    let whole: Element = title;
    while (whole.parentElement !== copy) whole = whole.parentElement!;
    if (whole === title) {
      title.nextElementSibling!.remove();
    }
    whole.remove();
  }
  copy.querySelector(':scope > [role="status"]')?.remove();
  return copy.outerHTML;
}

describe('the sections', () => {
  it('are Look, Answering and Lock, This Mac, Tokens and About, in that order', async () => {
    ov.current = SESSION;
    await screen();
    expect(headingsOf(page())).toEqual(['Look', 'Answering', 'This Mac', 'Tokens', 'About']);
    expect(page().firstElementChild!.matches('header.list-head'), 'the head first').toBe(true);
    const inOrder = [
      headingOf(page(), 'Look')!,
      cardOf(page(), 'Look'),
      status(),
      headingOf(page(), 'Answering')!,
      cardOf(page(), 'Answering'),
      page().querySelector('button.lock-now')!,
      headingOf(page(), 'This Mac')!,
      cardOf(page(), 'This Mac'),
      headingOf(page(), 'Tokens')!,
      cardOf(page(), 'Tokens'),
      headingOf(page(), 'About')!,
      cardOf(page(), 'About'),
    ];
    inOrder.slice(1).forEach((node, i) => {
      expect(inOrder[i]!.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING, `piece ${i + 1}`).not.toBe(0);
    });
  });

  it.each([
    ['all of them, with Lock', SESSION, {}, {}],
    ['all of them, without Lock', null, {}, {}],
    ['no word of the Mac', null, { mac: undefined }, {}],
    ['a key row with a day in it', SESSION, {}, {}],
    ['no display', null, { display: null }, {}],
  ] as const)("is today's page with the new sections added and nothing else changed: %s", async (name, current, over, display) => {
    ov.current = current;
    const rows = () =>
      name === 'a key row with a day in it'
        ? [h('div', { class: 'role-row', 'data-setting': 'key' }, h('span', { class: 'row-value' }, 'ab12 (from 2026-12-01)'))]
        : slotRows();
    const state = stateOf(over, display);
    await screen({ state, rows });
    expect(withoutNew(page())).toBe((await todays(state, rows())).outerHTML);
  });

  it("has the slots' rows each once, in today's order", async () => {
    const rows = slotRows();
    await screen({ rows: () => rows });
    const drawn = [...page().querySelectorAll('[data-setting]')];
    expect(drawn.map((r) => r.getAttribute('data-setting'))).toEqual(['face-id', 'key', 'other']);
    expect(drawn).toEqual([rows[2], rows[1], rows[0]]);
    expect([...cardOf(page(), 'Answering').children]).toEqual(drawn);
  });

  it('with no rows and no session has no Answering and no Lock', async () => {
    await screen({ rows: () => [] });
    expect(headingsOf(page())).toEqual(['Look', 'This Mac', 'Tokens', 'About']);
    expect(page().querySelector('.lock-now')).toBeNull();
  });

  it('with no display has no About, and Tokens still says it has no figures', async () => {
    await screen({ state: stateOf({ display: null }), rows: () => [] });
    expect(headingsOf(page())).toEqual(['Look', 'This Mac', 'Tokens']);
    expect(cardOf(page(), 'Tokens').querySelector('.row-value')!.textContent).toBe('No figures yet');
  });

  it('has no style attribute, and takes a name as text', async () => {
    await screen({ names: [{ id: 'harbour', name: '<b>Harbour</b>' }, NAMES[1]!] });
    expect(lookNames()).toEqual(['<b>Harbour</b>', 'Path']);
    expect(page().querySelector('b')).toBeNull();
    expect(page().querySelector('[style]')).toBeNull();
  });

  it("has two classes of the look's own, which today's stylesheet does not know", async () => {
    await screen();
    const own = [...page().querySelectorAll('[class]')].flatMap((el) => [...el.classList].filter((c) => c.startsWith('plain-')));
    expect([...new Set(own)].sort()).toEqual(['plain-choice', 'plain-said']);
    const today = readFileSync(join(__dirname, '..', 'public', 'app.css'), 'utf8');
    expect(today).not.toContain('plain-choice');
    expect(today).not.toContain('plain-said');
  });

  it('under base.css the empty status line takes its own gap back, and is not taken out of the page', async () => {
    await screen();
    expect(status().matches('.status.plain-said:empty')).toBe(true);
    const rules = rulesOf(readFileSync(join(__dirname, '..', 'public', 'app', 'look', 'base.css'), 'utf8'));
    const given = (selector: string) =>
      Object.fromEntries(rules.filter((r) => r.ctx.length === 0 && r.selectors.includes(selector)).flatMap((r) => [...r.decls]));
    expect(page().matches('.list')).toBe(true);
    expect(given('.plain-said:empty')).toEqual({ 'margin-top': `-${given('.list').gap}` });
    expect(given('.plain-said')).toEqual({});
  });
});

describe('the Look section', () => {
  it('has one button for each name, in the order given', async () => {
    await screen();
    expect(lookNames()).toEqual(['Harbour', 'Path', 'Quay', TODAY_NAME]);
    for (const button of looks()) {
      expect(button.getAttribute('type')).toBe('button');
      // As the Lock row is built: a row, and in it a button with no border and no ground, the full width.
      expect([...button.classList].sort()).toEqual(['role-text', 'w-100']);
      const around = button.parentElement!;
      expect(around.tagName).toBe('DIV');
      expect([...around.classList].sort()).toEqual(['plain-choice', 'role-row']);
      expect(around.children).toHaveLength(1);
      expect(around.parentElement).toBe(cardOf(page(), 'Look'));
    }
  });

  it('under base.css the button is the whole row, with the padding, colour and weight of the other rows', () => {
    const rules = rulesOf(readFileSync(join(__dirname, '..', 'public', 'app', 'look', 'base.css'), 'utf8'));
    const given = (selector: string) =>
      Object.fromEntries(rules.filter((r) => r.ctx.length === 0 && r.selectors.includes(selector)).flatMap((r) => [...r.decls]));
    expect(given('.plain-choice')).toEqual({ padding: '0' });
    expect(given('.plain-choice > .role-text')).toEqual({
      padding: '11px 16px',
      'min-height': '44px',
      color: 'var(--text)',
      'font-weight': '400',
    });
    // Both are as strong as .role-row's own padding at least, so they must come after it.
    const at = (selector: string) => rules.findIndex((r) => r.selectors.includes(selector));
    expect(at('.plain-choice')).toBeGreaterThan(at('.role-row'));
  });

  it('has in a row the name, the room between, and the mark only when there is one', async () => {
    await screen();
    await tap('Path');
    const parts = (name: string) => [...look(name).children].map((el) => [el.tagName, el.className, el.textContent]);
    const room = ['SPAN', 'row-label', ''];
    expect(parts('Harbour')).toEqual([['SPAN', '', 'Harbour'], room, ['SPAN', 'row-value', TICK]]);
    expect(parts('Path')).toEqual([['SPAN', '', 'Path'], room, ['SPAN', 'row-value', 'Loading']]);
    expect(parts('Quay')).toEqual([['SPAN', '', 'Quay'], room]);
    for (const button of looks()) {
      expect(button.children[1]!.getAttribute('aria-hidden')).toBe('true');
      expect(button.firstElementChild!.hasAttribute('aria-hidden')).toBe(false);
    }
  });

  it.each(['app.css', 'app/look/base.css'])('%s has the classes of a row, at least 44 px high, and its room grows', (file) => {
    const rules = rulesOf(readFileSync(join(__dirname, '..', 'public', file), 'utf8')).filter((r) => r.ctx.length === 0);
    const of = (selector: string) => rules.filter((r) => r.selectors.includes(selector));
    for (const selector of ['.role-row', '.role-text', '.w-100']) expect(of(selector), selector).not.toEqual([]);
    expect(of('.role-row').map((r) => r.decls.get('min-height'))).toContain('44px');
    // A button centres its words: the empty part grows and puts the mark at the far end.
    expect(of('.role-row .row-label').map((r) => r.decls.get('flex'))).toContain('1 1 auto');
  });

  it('ticks the worn one alone: pressed, with a mark the screen reader does not hear', async () => {
    await screen({ worn: 'path' });
    expect(ticked()).toEqual(['Path']);
    expect(looks().map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false', 'false']);
    expect(withTick()).toEqual(['Path']);
    const mark = look('Path').querySelector('.row-value')!;
    expect(mark.textContent).toBe(TICK);
    expect(mark.getAttribute('aria-hidden')).toBe('true');
    expect(page().querySelector('svg'), 'no picture: today\'s stylesheet paints none').toBeNull();
  });

  it.each([
    ['the plain look', null],
    ['a word that is no name', 'gone'],
  ])('ticks nothing for %s', async (_name, worn) => {
    await screen({ worn });
    expect(ticked()).toEqual([]);
    expect(withTick()).toEqual([]);
    expect(lookNames()).toEqual(['Harbour', 'Path', 'Quay', TODAY_NAME]);
  });

  it.each([
    ['no name', []],
    ['one name', [{ id: 'today', name: TODAY_NAME }]],
  ])('is not there with %s', async (_name, names) => {
    await screen({ names });
    expect(headingsOf(page())).toEqual(['Answering', 'This Mac', 'Tokens', 'About']);
    expect(page().querySelector('[aria-pressed], [role="status"]')).toBeNull();
  });

  it('is there from the second name on', async () => {
    await screen({ names: NAMES.slice(0, 2) });
    expect(lookNames()).toEqual(['Harbour', 'Path']);
  });

  it('has one empty status line from the first draw', async () => {
    await screen();
    expect(status().textContent).toBe('');
    expect(status().matches('.status')).toBe(true);
  });
});

describe('This Mac', () => {
  it.each([
    ['seen, wake on', MAC, false],
    ['not seen for an hour', { seenAt: '2026-12-02T21:00:00Z', wake: 'on' }, true],
    ['wake off', { seenAt: MAC.seenAt, wake: 'off' }, true],
  ])("has today's line: %s", async (_name, mac, marked) => {
    const state = stateOf({ mac });
    await screen({ state });
    const { macLine } = await import(/* @vite-ignore */ VIEW_HOME_JS);
    const line = macLine(state, new Date())!;
    expect(line.marked).toBe(marked);
    const card = cardOf(page(), 'This Mac');
    expect(card.textContent).toBe(line.text);
    expect(card.querySelector('strong')?.textContent ?? null).toBe(marked ? line.text : null);
  });

  it.each([
    ['no mac', undefined],
    ['a null mac', null],
    ['a time that is none', { seenAt: 'soon', wake: 'on' }],
  ])('is not there with %s', async (_name, mac) => {
    await screen({ state: stateOf({ mac }) });
    expect(headingsOf(page())).toEqual(['Look', 'Answering', 'Tokens', 'About']);
  });
});

describe('Tokens', () => {
  it.each([
    ['a percentage', { usage: usage({ usedPercent: 42 }) }, '42%'],
    ['usage without an allowance', { usage: usage(null) }, 'Unavailable'],
    ['no usage', { usage: undefined }, 'No figures yet'],
  ])("is one row to #/tokens with the plain home's figure: %s", async (_name, display, figure) => {
    const state = stateOf({}, display);
    await screen({ state });
    const card = cardOf(page(), 'Tokens');
    expect(card.children).toHaveLength(1);
    const link = card.firstElementChild!;
    expect(link.matches('a.role-row[href="#/tokens"]')).toBe(true);
    expect(link.querySelector('.row-label')!.textContent).toBe('This week');
    expect(link.querySelector('.row-value')!.textContent).toBe(figure);
    const { plainHome } = await import(/* @vite-ignore */ HOME_JS);
    const home = plainHome(state, { now: new Date(), arg: null, item: null, entries: [], rows: [], act: {} });
    expect(home.querySelector('a[href="#/tokens"] .plain-figure')!.textContent).toBe(figure);
  });
});

describe('a tap on a look', () => {
  it('asks for it, and its row says "Loading" while the old tick stays', async () => {
    const s = await screen();
    await tap('Path');
    expect(s.pick.mock.calls).toEqual([['path']]);
    expect(loading()).toEqual(['Path']);
    expect(look('Path').querySelector('.row-value')!.textContent).toBe('Loading');
    expect(ticked()).toEqual(['Harbour']);
    expect(status().textContent).toBe('');
    // It stores nothing itself.
    expect(localStorage.length).toBe(0);
    s.worn = 'path';
    s.draw();
    await s.picks[0]!.end(true);
    expect(loading()).toEqual([]);
    expect(ticked()).toEqual(['Path']);
    expect(status().textContent).toBe('');
    expect(localStorage.length).toBe(0);
  });

  it.each([
    ['harbour', 'Path', PATH_FAILED],
    ['harbour', TODAY_NAME, "Today's look could not be loaded. Harbour stays."],
    ['today', 'Path', "Path could not be loaded. Today's look stays."],
    [null, 'Path', 'Path could not be loaded.'],
    ['gone', 'Path', 'Path could not be loaded.'],
  ])('that does not load, with %j worn and %s tapped, is said in the status line', async (worn, name, words) => {
    const s = await screen({ worn });
    const line = status();
    await tap(name);
    await s.picks[0]!.end(false);
    // Into the line that stood there, so that a phone speaks it.
    expect(line.isConnected).toBe(true);
    expect(line.textContent).toBe(words);
    expect(status()).toBe(line);
    expect(loading()).toEqual([]);
    expect(ticked()).toEqual(worn === 'harbour' ? ['Harbour'] : worn === 'today' ? [TODAY_NAME] : []);
  });

  it('on the worn one does nothing', async () => {
    const s = await screen();
    const before = page().outerHTML;
    await tap('Harbour');
    expect(s.pick).not.toHaveBeenCalled();
    expect(page().outerHTML).toBe(before);
    expect(localStorage.length).toBe(0);
  });

  it('on the worn one clears nothing: not a failure, and not another still loading', async () => {
    const s = await screen();
    await tap('Path');
    await tap('Harbour');
    expect(loading()).toEqual(['Path']);
    await s.picks[0]!.end(false);
    await tap('Harbour');
    expect(status().textContent).toBe(PATH_FAILED);
    s.draw();
    expect(status().textContent).toBe(PATH_FAILED);
    expect(s.pick.mock.calls).toEqual([['path']]);
  });

  it('keeps "Loading" over a new draw', async () => {
    const s = await screen();
    await tap('Path');
    s.draw();
    expect(loading()).toEqual(['Path']);
    expect(status().textContent).toBe('');
  });

  it('says "Loading" no longer once the tapped look is worn, before the answer has come', async () => {
    const s = await screen();
    await tap('Path');
    s.worn = 'path';
    s.draw();
    expect(loading()).toEqual([]);
    expect(withTick()).toEqual(['Path']);
    expect(ticked()).toEqual(['Path']);
  });

  it('does not hide "Loading" from a screen reader', async () => {
    await screen();
    await tap('Path');
    const word = look('Path').querySelector('.row-value')!;
    expect(word.textContent).toBe('Loading');
    expect(word.closest('[aria-hidden]')).toBeNull();
  });

  describe('when the page is drawn again with the focus on a look', () => {
    it('gives it to the same look in the new page', async () => {
      const s = await screen();
      look('Path').focus();
      s.draw();
      await settle();
      expect(document.activeElement).toBe(look('Path'));
    });

    it('leaves it with what has taken it in the meantime', async () => {
      const s = await screen();
      look('Path').focus();
      s.draw();
      // At once, before the focus is given back.
      const back = page().querySelector<HTMLElement>('a.back')!;
      back.focus();
      await settle();
      expect(document.activeElement).toBe(back);
    });
  });

  it('that failed after a new draw is said on the page that stands', async () => {
    const s = await screen();
    await tap('Path');
    s.draw();
    await s.picks[0]!.end(false);
    expect(status().textContent).toBe(PATH_FAILED);
    expect(loading()).toEqual([]);
  });

  it('keeps the failure over a new draw', async () => {
    const s = await screen();
    await tap('Path');
    await s.picks[0]!.end(false);
    s.draw();
    expect(status().textContent).toBe(PATH_FAILED);
    expect(ticked()).toEqual(['Harbour']);
  });

  it('drops the failure at the next tap', async () => {
    const s = await screen();
    await tap('Path');
    await s.picks[0]!.end(false);
    await tap('Quay');
    expect(status().textContent).toBe('');
    expect(loading()).toEqual(['Quay']);
    s.draw();
    expect(status().textContent).toBe('');
  });

  describe('when there are two', () => {
    it('one that gives false although its look is worn by then is no failure: nothing is said, the tick moves', async () => {
      const s = await screen();
      await tap('Path');
      s.worn = 'path';
      await s.picks[0]!.end(false);
      expect(status().textContent).toBe('');
      expect(ticked()).toEqual(['Path']);
      expect(withTick()).toEqual(['Path']);
      expect(loading()).toEqual([]);
      s.draw();
      expect(status().textContent).toBe('');
    });

    it('the earlier one giving false says nothing, and the later row goes on loading', async () => {
      const s = await screen();
      await tap('Path');
      await tap('Quay');
      expect(s.picks.map((p) => p.id)).toEqual(['path', 'quay']);
      expect(loading()).toEqual(['Quay']);
      await s.picks[0]!.end(false);
      expect(status().textContent).toBe('');
      expect(loading()).toEqual(['Quay']);
      s.worn = 'quay';
      s.draw();
      await s.picks[1]!.end(true);
      expect(ticked()).toEqual(['Quay']);
      expect(loading()).toEqual([]);
      expect(status().textContent).toBe('');
    });

    it('a failure is of the later one alone, whenever the earlier one answers', async () => {
      const s = await screen();
      await tap('Path');
      await tap('Quay');
      await s.picks[1]!.end(false);
      await s.picks[0]!.end(false);
      expect(status().textContent).toBe('Quay could not be loaded. Harbour stays.');
      expect(loading()).toEqual([]);
    });
  });

  describe('and leaving Settings', () => {
    it.each(['Loading', 'the failure'])('takes %s away', async (word) => {
      const s = await screen();
      await tap('Path');
      if (word === 'the failure') await s.picks[0]!.end(false);
      await go('#/');
      await go('#/settings');
      s.draw();
      expect(loading()).toEqual([]);
      expect(status().textContent).toBe('');
    });

    it('a change that fails after they left is not told on return', async () => {
      const s = await screen();
      await tap('Path');
      await go('#/');
      await s.picks[0]!.end(false);
      await go('#/settings');
      s.draw();
      expect(status().textContent).toBe('');
    });

    it('back while it still loads shows nothing of it, and a failure then is not told', async () => {
      const s = await screen();
      await tap('Path');
      await go('#/');
      await go('#/settings');
      s.draw();
      expect(loading()).toEqual([]);
      expect(status().textContent).toBe('');
      await s.picks[0]!.end(false);
      expect(status().textContent).toBe('');
      expect(loading()).toEqual([]);
      s.draw();
      expect(status().textContent).toBe('');
      expect(ticked()).toEqual(['Harbour']);
    });

    it('listens once for it, stays through a hash that is still Settings, and then takes the listener off', async () => {
      const s = await screen();
      // What other modules listen with is not counted.
      const others = hashListeners.size;
      await tap('Path');
      await tap('Quay');
      await s.picks[1]!.end(false);
      expect(hashListeners.size).toBe(others + 1);
      await go('#/settings/');
      expect(hashListeners.size).toBe(others + 1);
      s.draw();
      expect(status().textContent).toBe('Quay could not be loaded. Harbour stays.');
      await go('#/tokens');
      expect(hashListeners.size).toBe(others);
    });
  });
});

describe('CHOICES', () => {
  it('is the ids of THEMES and then today, with a made-up list', () => {
    const source = readFileSync(join(__dirname, '..', 'public', 'app', 'look', 'themes.js'), 'utf8');
    const list = /export const THEMES = Object\.freeze\(\[[\s\S]*?\]\);/;
    expect(source).toMatch(list);
    // The module's own lines with another list in THEMES' place.
    const made = source.replace(list, `const THEMES = Object.freeze(${JSON.stringify(THREE)});`).replace(/^export /gm, '');
    const got = new Function(`${made}\nreturn CHOICES;`)() as string[];
    expect(got).toEqual(['harbour', 'path', 'quay', 'today']);
  });
});

// ------------------------------------------------------------------------------------------------ through start.js

const PLAIN_SCREENS = ['home', 'group', 'decided', 'decided-item', 'plan', 'settings'];

/**
 * The page as look/start.js starts it, with made-up themes and slots; the router, the dressing and Settings are the
 * real ones. The sheets' links stand out of the document, where happy-dom fetches nothing.
 */
async function start(
  o: {
    themes?: typeof THREE;
    stored?: string;
    hash?: string;
    state?: any;
    slots?: () => Promise<any[]>;
    changeRejects?: boolean;
    /** The sheet worn from the start is left without an answer. */
    keepSheet?: boolean;
    /** The load gives its answer only once this has settled; the page is drawn by then. */
    held?: Promise<void>;
    /** What becomes of app.css when today's look is stored; it loads if nothing is said. */
    appCss?: 'load' | 'error' | 'silent';
    /** Done while the lock is still closed. */
    locked?: (made: any) => Promise<void>;
  } = {},
) {
  const themes = o.themes ?? THREE;
  if (o.stored !== undefined) localStorage.setItem('look', o.stored);
  const holder = document.createElement('div');
  const answered = new Set<Element>();
  const metas = ['light', 'dark'].map((scheme) => {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    meta.setAttribute('content', '#000000');
    meta.setAttribute('media', `(prefers-color-scheme: ${scheme})`);
    return meta;
  });
  const base = document.createElement('link');
  base.setAttribute('data-look', 'base');
  // No rel, so nothing is fetched.
  base.setAttribute('href', BASE_CSS);
  Object.defineProperty(base, 'sheet', { configurable: true, value: { cssRules: [{}], media: { mediaText: 'all' } } });
  document.head.replaceChildren(...metas, base);
  vi.spyOn(document.head, 'append').mockImplementation((...nodes) => holder.append(...nodes));
  const query = document.querySelector.bind(document);
  vi.spyOn(document, 'querySelector').mockImplementation(
    (selector: string) => query(selector) ?? (selector === BASE_LINK ? holder.querySelector(selector) : null),
  );

  const made = {
    server: { state: o.state ?? stateOf() },
    look: null as any,
    api: null as any,
    reload: vi.fn(),
    /** What was stored at each redraw that start.js asked for. */
    redraws: [] as (string | null)[],
    /** The sheets that were asked for and have not answered. */
    waiting: (): HTMLLinkElement[] => [...holder.querySelectorAll('link')].filter((l) => !answered.has(l)),
    asked: (): (string | null)[] => made.waiting().map((l: HTMLLinkElement) => l.getAttribute('href')),
    answer: async (type: 'load' | 'error', links?: HTMLLinkElement[]): Promise<void> => {
      for (const link of links ?? made.waiting()) {
        answered.add(link);
        if (type === 'load') {
          const media = { mediaText: link.getAttribute('media') ?? 'all' };
          Object.defineProperty(link, 'sheet', { configurable: true, value: { cssRules: [{}], media } });
        }
        link.dispatchEvent(new Event(type));
      }
      await settle();
    },
  };

  vi.doMock(THEMES_JS, () => ({
    TODAY: 'today',
    DEFAULT_THEME: 'harbour',
    THEMES: themes,
    CHOICES: [...themes.map((t) => t.id), 'today'],
    themeOf: (id: string | null, list = themes) => list.find((t) => t.id === id) ?? list.find((t) => t.id === 'harbour') ?? null,
  }));
  vi.doMock(LOCK_JS, async (original) => ({ ...(await original<object>()), openLock: async () => o.locked?.(made) }));
  vi.doMock(FETCH_JS, async (original) => ({
    ...(await original<object>()),
    pageFetch: async (url: string) => {
      // A refused pulse stops the loop.
      if (url.startsWith('/api/pulse')) return { ok: false, status: 401, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => (url === '/api/state' ? made.server.state : {}) };
    },
  }));
  vi.doMock(ROUTER_JS, async (original) => {
    const actual = await original<any>();
    return {
      ...actual,
      load: async (fetcher: unknown, _reload: unknown, _slots: unknown, given: unknown) => {
        made.look = given;
        const fake = async () => [{ settings: () => slotRows()[0] }, { settings: () => slotRows()[1] }, { settings: () => slotRows()[2] }];
        const api = await actual.load(fetcher, made.reload, await (o.slots ?? fake)(), given);
        made.api = {
          ...api,
          redraw: () => {
            made.redraws.push(localStorage.getItem('look'));
            api.redraw();
          },
        };
        await o.held;
        return made.api;
      },
    };
  });
  if (o.changeRejects === true) {
    vi.doMock(DRESS_JS, async (original) => ({
      ...(await original<object>()),
      change: () => Promise.reject(new Error('change broke')),
    }));
  }

  location.hash = o.hash ?? '#/settings';
  await import(/* @vite-ignore */ START_JS);
  await settle();
  // Today's look, chosen before this load: the lock waits for app.css.
  if (o.stored === 'today') {
    if (o.appCss === 'silent') await advance(4000);
    else await made.answer(o.appCss ?? 'load');
  }
  for (let rounds = 0; rounds < 50 && made.api === null; rounds++) await settle();
  expect(made.api, 'the page was loaded').not.toBeNull();
  // A theme worn from the start has its own sheet's answer out of the way.
  if (o.keepSheet !== true) await made.answer('load');
  return made;
}

const theme = () => document.documentElement.getAttribute('data-theme');
const screens = (p: { look: any }) => Object.keys(p.look.screens);
const home = () => app().querySelector('[data-screen="home"]')!;

describe('the change of look, from Settings', () => {
  it("has the themes in the order of the list, and today's look last", async () => {
    await start();
    expect(lookNames()).toEqual(['Harbour', 'Path', 'Quay', TODAY_NAME]);
    expect(ticked()).toEqual(['Harbour']);
  });

  it("has the slots' rows once each, in today's order", async () => {
    await start();
    expect([...page().querySelectorAll('[data-setting]')].map((r) => r.getAttribute('data-setting'))).toEqual(['face-id', 'key', 'other']);
  });

  it('changes the look with no reload, then stores the word, and stays on Settings, drawn anew', async () => {
    const p = await start();
    const before = page();
    await tap('Path');
    expect(p.asked()).toEqual([sheetOf('path')]);
    expect(loading()).toEqual(['Path']);
    expect(theme()).toBe('harbour');
    expect(localStorage.getItem('look')).toBeNull();
    await p.answer('load');
    expect(theme()).toBe('path');
    expect(localStorage.getItem('look')).toBe('path');
    expect(location.hash).toBe('#/settings');
    expect(page()).not.toBe(before);
    expect(app().querySelectorAll('[data-screen]')).toHaveLength(1);
    expect(ticked()).toEqual(['Path']);
    expect(withTick()).toEqual(['Path']);
    expect(loading()).toEqual([]);
    expect(status().textContent).toBe('');
    expect(p.reload).not.toHaveBeenCalled();
  });

  it('with a sheet that fails keeps the old tick, says so, and stores nothing', async () => {
    const p = await start();
    await tap('Path');
    await p.answer('error');
    expect(status().textContent).toBe(PATH_FAILED);
    expect(ticked()).toEqual(['Harbour']);
    expect(loading()).toEqual([]);
    expect(theme()).toBe('harbour');
    expect(localStorage.length).toBe(0);
  });

  it('that breaks on the way is told as one that did not load', async () => {
    await start({ changeRejects: true });
    await tap('Path');
    expect(status().textContent).toBe(PATH_FAILED);
    expect(ticked()).toEqual(['Harbour']);
    expect(localStorage.length).toBe(0);
  });

  it('on the worn look asks for no sheet, stores nothing and says nothing', async () => {
    const p = await start();
    const before = page();
    await tap('Harbour');
    expect(p.asked()).toEqual([]);
    expect(localStorage.length).toBe(0);
    expect(loading()).toEqual([]);
    expect(status().textContent).toBe('');
    expect(page()).toBe(before);
  });

  it('by two taps, the first one slow, wears and stores the second, with no word of the first', async () => {
    const p = await start();
    await tap('Path');
    const slow = p.waiting();
    await tap('Quay');
    expect(loading()).toEqual(['Quay']);
    expect(status().textContent).toBe('');
    const quick = p.waiting().filter((l) => l.getAttribute('href') === sheetOf('quay'));
    await p.answer('load', quick);
    expect(ticked()).toEqual(['Quay']);
    expect(localStorage.getItem('look')).toBe('quay');
    await p.answer('load', slow);
    expect(theme()).toBe('quay');
    expect(ticked()).toEqual(['Quay']);
    expect(localStorage.getItem('look')).toBe('quay');
    expect(status().textContent).toBe('');
  });

  it("goes to today's look and back to a theme, by taps in Settings", async () => {
    const p = await start();
    const one = p.look;
    expect(screens(p)).toEqual(expect.arrayContaining(PLAIN_SCREENS));

    await tap(TODAY_NAME);
    await p.answer('load');
    expect(localStorage.getItem('look')).toBe('today');
    expect(theme()).toBeNull();
    expect(p.look).toBe(one);
    expect(screens(p)).toEqual(['settings']);
    expect(ticked()).toEqual([TODAY_NAME]);
    await go('#/');
    expect(home().classList.contains('plain-home')).toBe(false);
    await go('#/settings');
    expect(lookNames()).toEqual(['Harbour', 'Path', 'Quay', TODAY_NAME]);

    await tap('Harbour');
    expect(p.asked()).toEqual([BASE_CSS, sheetOf('harbour')]);
    await p.answer('load');
    expect(localStorage.getItem('look')).toBe('harbour');
    expect(theme()).toBe('harbour');
    expect(screens(p)).toEqual(expect.arrayContaining(PLAIN_SCREENS));
    expect(ticked()).toEqual(['Harbour']);
    await go('#/');
    expect(home().classList.contains('plain-home')).toBe(true);
    expect(p.reload).not.toHaveBeenCalled();
  });

  it("on a page loaded with today stored has the way back in today's Settings", async () => {
    const p = await start({ stored: 'today' });
    expect(screens(p)).toEqual(['settings']);
    expect(lookNames()).toEqual(['Harbour', 'Path', 'Quay', TODAY_NAME]);
    expect(ticked()).toEqual([TODAY_NAME]);
    await tap('Path');
    await p.answer('load');
    expect(theme()).toBe('path');
    expect(localStorage.getItem('look')).toBe('path');
    expect(screens(p)).toEqual(expect.arrayContaining(PLAIN_SCREENS));
    expect(ticked()).toEqual(['Path']);
  });

  it('with one theme and today stored has Settings from those two names', async () => {
    const p = await start({ themes: [HARBOUR], stored: 'today' });
    expect(screens(p)).toEqual(['settings']);
    expect(lookNames()).toEqual(['Harbour', TODAY_NAME]);
  });

  it('keeps "Loading" over a refresh that draws Settings anew, and ends as ever', async () => {
    const p = await start();
    await tap('Path');
    const before = page();
    p.server.state = stateOf({ mac: { seenAt: MAC.seenAt, wake: 'off' } });
    await p.api.refresh();
    await settle();
    expect(page()).not.toBe(before);
    expect(loading()).toEqual(['Path']);
    await p.answer('load');
    expect(loading()).toEqual([]);
    expect(ticked()).toEqual(['Path']);
  });

  it('keeps the failure over a refresh that draws Settings anew', async () => {
    const p = await start();
    await tap('Path');
    await p.answer('error');
    const before = page();
    p.server.state = stateOf({ mac: { seenAt: MAC.seenAt, wake: 'off' } });
    await p.api.refresh();
    await settle();
    expect(page()).not.toBe(before);
    expect(status().textContent).toBe(PATH_FAILED);
    expect(ticked()).toEqual(['Harbour']);
  });

  it('goes on when the principal leaves Settings while it loads', async () => {
    const p = await start();
    await tap('Path');
    await go('#/');
    await p.answer('load');
    expect(theme()).toBe('path');
    expect(localStorage.getItem('look')).toBe('path');
    expect(location.hash).toBe('#/');
    await go('#/settings');
    expect(ticked()).toEqual(['Path']);
    expect(loading()).toEqual([]);
  });

  it('that ends well after they came back moves the tick, with no "Loading" in between', async () => {
    const p = await start();
    await tap('Path');
    await go('#/');
    await go('#/settings');
    expect(loading()).toEqual([]);
    expect(status().textContent).toBe('');
    expect(ticked()).toEqual(['Harbour']);
    await p.answer('load');
    expect(ticked()).toEqual(['Path']);
    expect(withTick()).toEqual(['Path']);
    expect(loading()).toEqual([]);
    expect(localStorage.getItem('look')).toBe('path');
  });

  it('is made although the phone refuses to store it, with no word of that', async () => {
    const p = await start();
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('refused');
      },
    });
    await tap('Path');
    await p.answer('load');
    expect(theme()).toBe('path');
    expect(ticked()).toEqual(['Path']);
    expect(loading()).toEqual([]);
    expect(status().textContent).toBe('');
  });

  describe('and a theme whose first sheet fails after the page is drawn', () => {
    it('has Settings drawn anew with nothing ticked and nothing pressed', async () => {
      const p = await start({ keepSheet: true });
      expect(p.asked()).toEqual([sheetOf('harbour')]);
      expect(ticked()).toEqual(['Harbour']);
      const before = page();
      await p.answer('error');
      expect(theme()).toBeNull();
      expect(page()).not.toBe(before);
      expect(ticked()).toEqual([]);
      expect(withTick()).toEqual([]);
      expect(looks().map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false', 'false']);
      expect(screens(p)).toEqual(expect.arrayContaining(PLAIN_SCREENS));
    });

    it('does the same when it fails before the load has answered', async () => {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      const p = await start({ keepSheet: true, held });
      expect(ticked()).toEqual(['Harbour']);
      await p.answer('error');
      release();
      await settle();
      expect(theme()).toBeNull();
      expect(ticked()).toEqual([]);
      expect(withTick()).toEqual([]);
    });

    it('has the home stand, drawn anew', async () => {
      const p = await start({ keepSheet: true, hash: '#/' });
      const before = home();
      await p.answer('error');
      // A plain home is mounted anew, and says which theme could not be drawn.
      expect(home()).not.toBe(before);
      expect(p.redraws).toHaveLength(1);
      expect(home().classList.contains('plain-home')).toBe(true);
      expect(home().textContent!.split('Harbour could not be drawn. Everything is here.')).toHaveLength(2);
      expect(home().textContent!.split('Harbour')).toHaveLength(2);
    });

    it('draws nothing anew for a sheet that loads, which changes nothing worn', async () => {
      const p = await start({ keepSheet: true });
      const before = page();
      await p.answer('load');
      expect(page()).toBe(before);
      expect(p.redraws).toEqual([]);
    });

    it("starts the answer buttons' guard again before the page is drawn anew", async () => {
      const p = await start({ keepSheet: true });
      const held = await import(/* @vite-ignore */ '../public/app/view-held.js');
      /** How many times the page had been drawn anew at each start of the guard. */
      const drawnAt: number[] = [];
      held.useAboveMoved(() => drawnAt.push(p.redraws.length));
      await p.answer('error');
      expect(p.redraws).toHaveLength(1);
      expect(drawnAt[0]).toBe(0);
      held.useAboveMoved(null);
    });

    it('draws nothing anew, after a pick, for a sheet that changes nothing worn', async () => {
      const p = await start({ keepSheet: true });
      const first = p.waiting();
      await tap('Path');
      await p.answer('load', p.waiting().filter((l) => l.getAttribute('href') === sheetOf('path')));
      expect(p.redraws).toEqual(['path']);
      await p.answer('load', first);
      expect(theme()).toBe('path');
      expect(p.redraws).toEqual(['path']);
    });
  });

  describe('and a theme whose sheet answers before the page is drawn', () => {
    const HARBOUR_FAILED = 'Harbour could not be drawn. Everything is here.';
    const later = () => {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      return { held, release };
    };

    it('has the plain home with the line from the first draw, when the sheet failed under the lock', async () => {
      const { held, release } = later();
      const p = await start({ keepSheet: true, hash: '#/', held, locked: (made) => made.answer('error') });
      const first = home();
      expect(first.classList.contains('plain-home')).toBe(true);
      expect(first.textContent!.split(HARBOUR_FAILED)).toHaveLength(2);
      release();
      await settle();
      expect(p.redraws).toEqual([]);
      expect(home()).toBe(first);
    });

    it('has the screens set at once when the sheet fails during the load, and one new draw after it', async () => {
      const { held, release } = later();
      const p = await start({ keepSheet: true, hash: '#/', held });
      const first = home();
      const before = p.look.screens.home;
      await p.answer('error');
      expect(p.look.screens.home).not.toBe(before);
      expect(p.redraws).toEqual([]);
      expect(home()).toBe(first);
      release();
      await settle();
      expect(p.redraws).toHaveLength(1);
      expect(home().textContent!.split(HARBOUR_FAILED)).toHaveLength(2);
    });

    it('has the plain home with the line from the first draw, when the sheet was silent for 4 seconds under the lock', async () => {
      const p = await start({ keepSheet: true, hash: '#/', locked: () => advance(4000) });
      expect(theme()).toBeNull();
      expect(p.asked()).toEqual([]);
      expect(home().classList.contains('plain-home')).toBe(true);
      expect(home().textContent!.split(HARBOUR_FAILED)).toHaveLength(2);
      expect(p.redraws).toEqual([]);
    });

    it('has the plain home with the line once the sheet has been silent for 4 seconds, the lock open', async () => {
      const p = await start({ keepSheet: true, hash: '#/' });
      await advance(3999);
      expect(theme()).toBe('harbour');
      expect(home().textContent).not.toContain('could not be');
      await advance(1);
      expect(theme()).toBeNull();
      expect(home().classList.contains('plain-home')).toBe(true);
      expect(home().textContent!.split(HARBOUR_FAILED)).toHaveLength(2);
      expect(p.redraws).toHaveLength(1);
    });

    it.each(['under the lock', 'during the load'])('draws nothing anew for a sheet that loads %s', async (when) => {
      const { held, release } = later();
      const under = when === 'under the lock';
      const p = await start({ keepSheet: true, hash: '#/', held, ...(under ? { locked: (made: any) => made.answer('load') } : {}) });
      const first = home();
      if (!under) await p.answer('load');
      release();
      await settle();
      expect(p.redraws).toEqual([]);
      expect(home()).toBe(first);
      expect(home().textContent).not.toContain('could not be');
    });
  });

  describe("and today's look, stored, whose app.css does not come", () => {
    const TODAY_FAILED = "Today's look could not be loaded.";
    const told = () => home().textContent!.split(TODAY_FAILED).length - 1;

    it.each(['error', 'silent'] as const)('has the plain home say so, and keeps the choice (%s)', async (appCss) => {
      const p = await start({ stored: 'today', appCss, hash: '#/' });
      expect(home().classList.contains('plain-home')).toBe(true);
      expect(told()).toBe(1);
      expect(home().querySelector('.plain-head')!.nextElementSibling!.textContent).toBe(TODAY_FAILED);
      expect(home().textContent).not.toContain('could not be drawn');
      expect(localStorage.getItem('look')).toBe('today');
      p.server.state = stateOf({ mac: { seenAt: MAC.seenAt, wake: 'off' } });
      await p.api.refresh();
      await settle();
      expect(told(), 'after a new draw').toBe(1);
    });

    it('says it until a look is picked, and not only tried', async () => {
      const p = await start({ stored: 'today', appCss: 'error' });
      expect(ticked()).toEqual([]);
      await tap('Path');
      await p.answer('error');
      await go('#/');
      expect(told()).toBe(1);
      await go('#/settings');
      await tap('Path');
      await p.answer('load');
      await go('#/');
      expect(home().classList.contains('plain-home')).toBe(true);
      expect(home().textContent).not.toContain('could not be');
    });

    it('says nothing for the plain look with nothing stored', async () => {
      await start({ themes: [], hash: '#/' });
      expect(home().classList.contains('plain-home')).toBe(true);
      expect(home().textContent).not.toContain('could not be');
    });
  });

  describe('and the order of a change', () => {
    it("has today's home stand when the principal went Home while today's look loaded, the word stored first", async () => {
      const p = await start();
      await tap(TODAY_NAME);
      await go('#/');
      expect(home().classList.contains('plain-home')).toBe(true);
      await p.answer('load');
      expect(home().classList.contains('plain-home')).toBe(false);
      expect(p.redraws).toEqual(['today']);
    });

    it('has the plain home stand when they went Home while a theme loaded from today, the word stored first', async () => {
      const p = await start({ stored: 'today' });
      await tap('Path');
      await go('#/');
      expect(home().classList.contains('plain-home')).toBe(false);
      await p.answer('load');
      expect(home().classList.contains('plain-home')).toBe(true);
      expect(p.redraws).toEqual(['path']);
    });
  });

  describe('and the focus', () => {
    it("goes back to the tapped look's button in the new page, without a scroll", async () => {
      const p = await start();
      const tapped = look('Path');
      tapped.focus();
      await tap('Path');
      const focus = vi.spyOn(HTMLElement.prototype, 'focus');
      await p.answer('load');
      expect(look('Path')).not.toBe(tapped);
      expect(document.activeElement).toBe(look('Path'));
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    });

    it('is not taken from where the principal has put it since', async () => {
      const p = await start();
      look('Path').focus();
      await tap('Path');
      page().querySelector<HTMLElement>('a.back')!.focus();
      await p.answer('load');
      expect(looks()).not.toContain(document.activeElement);
    });

    it('is not given to a button that did not have it', async () => {
      const p = await start();
      await tap('Path');
      await p.answer('load');
      expect(looks()).not.toContain(document.activeElement);
    });
  });

  it('that arrives while a decision is open: a tap on an answer within 600 ms does nothing', async () => {
    const GUARD = 600;
    const state = answeringState();
    ov.keyAt = state.answering.trustedKey.fingerprint;
    ov.current = SESSION;
    const p = await start({
      state,
      slots: async () => [
        {},
        (await import(/* @vite-ignore */ CARD_SLOT_JS)).slot,
        (await import(/* @vite-ignore */ SESSION_SLOT_JS)).slot,
        {},
        {},
        {},
      ],
    });
    const confirmView = await import(/* @vite-ignore */ CONFIRM_JS);
    const f = await fakeDeps({ current: SESSION });
    confirmView.useAnswering(f.deps);
    const confirm = () => app().querySelector<HTMLButtonElement>('button.confirm');
    const live = () => confirm() !== null && !confirm()!.disabled;
    const untilLive = async () => {
      for (let rounds = 0; rounds < 50 && !live(); rounds++) await settle();
      expect(live(), 'Confirm is live').toBe(true);
    };
    try {
      await tap('Path');
      await go('#/run/v2-tap');
      await untilLive();
      await advance(GUARD);
      expect(confirmView.tapOk(), 'past the guard').toBe(true);
      await p.answer('load');
      expect(theme()).toBe('path');
      const swappedAt = Date.now();
      await untilLive();
      await advance(swappedAt + GUARD - 1 - Date.now());
      // A session is held, so a tap that is taken signs the answer.
      const signed = () => f.log.filter((x) => x.startsWith('sign:')).length;
      click(confirm()!, () => {});
      await settle();
      expect(signed(), 'nothing signed at 599 ms').toBe(0);
      await advance(1);
      click(confirm()!, () => {});
      await settle();
      expect(signed(), 'one answer signed at 600 ms').toBe(1);
      for (let rounds = 0; rounds < 50 && confirmView.inFlightKey('v2-tap') !== null; rounds++) await settle();
    } finally {
      confirmView.useAnswering(null);
      confirmView.resetCardState();
    }
  });
});
