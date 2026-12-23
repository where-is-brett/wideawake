// @vitest-environment happy-dom
// Where a theme's home is mounted (look/mount.js), and what every home must offer. The theme is the made-up one of
// look-theme.ts. Made-up values only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps } from './fake-answering.ts';
import { FRESH, LINE_5, NOW, SPOT_NAMES, madeUpDays, madeUpTheme, offersMissing, useDay, type MadeOver } from './look-theme.ts';
import { makeActions } from '../public/app/write.js';
import { ANNOUNCE_GAP_MS, resetAnnouncerForTests } from '../public/app/announce.js';
import { setHomeRefresh, useAnswerPhase, useAnsweredNow, useNeedsYou } from '../public/app/view-run.js';
import { useAboveMoved } from '../public/app/view-held.js';
import { move, realMotion, useMotion } from '../public/app/motion.js';
import { resetHeavy, heavyHomeSection } from '../public/app/view-heavy.js';
import { macLine } from '../public/app/view-home.js';
import { staleEl } from '../public/app/view-status.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { answerPhase, answeredNow, holdAnswer, lineFor, needsYou,resetCardLines, resetHoldState, unsettledAway, useHold } from '../public/app/answer.js';
import { answeringChanged, resetCardState, restartGuard, useAnswering } from '../public/app/view-confirm.js';
import { load as openPage } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { dayView } from '../public/app/look/day.js';
import { goalView } from '../public/app/look/day.js';
import { goalBar } from '../public/app/look/bar.js';
import { draw } from '../public/app/look/draw.js';
import { mountedHome } from '../public/app/look/home.js';
import { h as kitH } from '../public/app/look/theme-kit.js';
import { baseNames } from './theme-wall.ts';

// Read by a path in a variable, so that each case fails on its own while a module is missing.
const MOUNT_JS = '../public/app/look/mount.js';
const FILES_JS = '../public/app/look/theme-files.js';
const THEMES_JS = '../public/app/look/themes.js';
const DRESS_JS = '../public/app/look/dress.js';
const START_JS = '../public/app/look/start.js';
const HOME_JS = '../public/app/look/home.js';
const LOCK_JS = '../public/app/lock.js';
const ROUTER_JS = '../public/app/router.js';
const MOTION_JS = '../public/app/motion.js';

const lineOf = (name: string) => `${name} could not be drawn. Everything is here.`;

const ctxOf = (over: Record<string, unknown> = {}) => ({
  now: NOW,
  arg: null,
  item: null,
  entries: [] as Node[],
  rows: [] as Node[],
  act: makeActions((async () => ({ ok: true, status: 200, json: async () => ({}) })) as never, async () => {}),
  ...over,
});

/** The day most cases start from: nine decisions in one area, a counted goal, nothing to give notice of. */
const stateOf = (over: Record<string, unknown> = {}, display: Record<string, unknown> = {}) => {
  const base = madeUpDays()[2]!.state;
  return {
    ...base,
    display: { ...base.display, plan: { now: { id: 'p-1', title: 'The intake form', done: 3, total: 5 }, next: [], later: [] }, ...display },
    ...over,
  };
};
/** The same, with one decision fewer. */
const fewer = (state: any, over: Record<string, unknown> = {}) => ({
  ...state,
  display: { ...state.display, items: state.display.items.slice(1) },
  ...over,
});
const fewerLast = (state: any) => ({ ...state, display: { ...state.display, items: state.display.items.slice(0, -1) } });
const noDisplay = () => ({ ...stateOf(), display: null });

const settle = async () => {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
};
const later = () => {
  let give!: (value: unknown) => void;
  const promise = new Promise<unknown>((resolve) => (give = resolve));
  return { promise, give };
};

/** A name no other case has used: a failed theme is remembered by its name for the whole load. */
let names = 0;
const newName = () => `Theme ${++names}`;

const moved = vi.fn();

/** A themed home, drawn and put on the page. */
async function open(o: { made?: MadeOver; name?: string; state?: any; load?: () => Promise<unknown>; wait?: number } = {}) {
  const theme = madeUpTheme(o.made);
  const load = vi.fn(o.load ?? (async () => theme.module));
  const name = o.name ?? newName();
  const { themedHome } = await import(/* @vite-ignore */ MOUNT_JS);
  let mounted: any;
  const make = themedHome({ name, load, ...(o.wait === undefined ? {} : { wait: o.wait }) });
  const show = (state: any) => {
    const main = document.createElement('main');
    main.id = 'app';
    mounted = make(state, ctxOf());
    main.append(mounted.node);
    document.body.replaceChildren(main);
    return mounted;
  };
  show(o.state ?? stateOf());
  const node = mounted.node as HTMLElement;
  const first = node.innerHTML;
  await settle();
  return {
    mounted,
    node,
    first,
    theme,
    load,
    name,
    make,
    show,
    update: (state: any) => mounted.update(state, ctxOf()),
  };
}

const plainIn = (node: Element) => node.querySelector<HTMLElement>('.plain-home');
const themeIn = (node: Element) => node.querySelector<HTMLElement>('.made-home');
const standsPlain = (node: Element) => plainIn(node) !== null && themeIn(node) === null;
const standsThemed = (node: Element) => themeIn(node) !== null && plainIn(node) === null;
const spot = (node: Element, name: string) => node.querySelector<HTMLElement>(`.made-${name}`)!;
const link = (root: Element, href: string) => root.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);

/** The plain home of the same state, off the page, for its words. It takes over the refresh after a hold change. */
const plainOf = (state: any) => mountedHome(state, ctxOf()).node;

/** The plain home stands in the node, with the failure's line directly under its head. */
function failed(node: Element, name: string) {
  expect(standsPlain(node), 'the plain home stands').toBe(true);
  const head = plainIn(node)!.querySelector('.plain-head')!;
  expect(head.nextElementSibling!.textContent).toBe(lineOf(name));
  expect(node.textContent!.split(lineOf(name))).toHaveLength(2);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  resetHeavy();
  resetAnnouncerForTests();
  useAnsweredNow(null);
  useAnswerPhase(null);
  useNeedsYou(null);
  useMotion(null);
  moved.mockClear();
  useAboveMoved(moved);
});
afterEach(() => {
  setHomeRefresh(null);
  useAnsweredNow(null);
  useAnswerPhase(null);
  useNeedsYou(null);
  useMotion(null);
  useAboveMoved(null);
  document.body.replaceChildren();
  vi.useRealTimers();
});

// -------------------------------------------------------------------------------------------------- on its way, and in

describe('a theme on its way', () => {
  it('has the plain home, without a line, until the module has come; then the theme, once', async () => {
    const wait = later();
    const theme = madeUpTheme();
    const state = stateOf();
    const page = await open({ state, load: () => wait.promise });
    expect(standsPlain(page.node)).toBe(true);
    expect(plainIn(page.node)!.outerHTML).toBe(plainOf(state).outerHTML);
    expect(page.load).toHaveBeenCalledTimes(1);
    expect(moved).not.toHaveBeenCalled();
    wait.give(theme.module);
    await settle();
    expect(page.mounted.node).toBe(page.node);
    expect(page.node.isConnected).toBe(true);
    expect(standsThemed(page.node)).toBe(true);
    expect(theme.made.homes).toBe(1);
    expect(moved).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(standsThemed(page.node)).toBe(true);
    expect(moved).toHaveBeenCalledTimes(1);
  });

  it('leaves the plain home it took down alone', async () => {
    const wait = later();
    const theme = madeUpTheme();
    const page = await open({ load: () => wait.promise });
    const plain = plainIn(page.node)!;
    wait.give(theme.module);
    await settle();
    const before = plain.innerHTML;
    useAnsweredNow((id) => id === 'g0-0');
    answeringChanged();
    expect(plain.isConnected).toBe(false);
    expect(plain.innerHTML).toBe(before);
  });

  it('stands from the first draw on a later visit, with no plain home between', async () => {
    const page = await open();
    page.mounted.leave();
    moved.mockClear();
    const again = page.show(stateOf());
    expect(standsThemed(again.node)).toBe(true);
    expect(page.load).toHaveBeenCalledTimes(1);
    expect(page.theme.made.homes).toBe(2);
  });

  it('draws the newest state when it comes', async () => {
    const wait = later();
    const theme = madeUpTheme();
    const state = stateOf();
    const page = await open({ state, load: () => wait.promise });
    page.update(fewer(state));
    wait.give(theme.module);
    await settle();
    expect(theme.made.views.at(-1)!.count.left).toBe(8);
    expect(spot(page.node, 'panel').textContent).toContain('8 decisions');
  });

  it('without a display has the plain home while the module waits, and takes its place when a display comes', async () => {
    const page = await open({ state: noDisplay() });
    expect(standsPlain(page.node)).toBe(true);
    expect(page.node.textContent).toContain('Nothing here yet.');
    expect(page.theme.made.homes).toBe(0);
    moved.mockClear();
    page.update(stateOf());
    await settle();
    expect(standsThemed(page.node)).toBe(true);
    expect(page.mounted.node).toBe(page.node);
    expect(moved).toHaveBeenCalledTimes(1);
  });

  it('gives way to the plain home when the display goes, without a line, and comes back with it', async () => {
    const page = await open();
    moved.mockClear();
    page.update(noDisplay());
    await settle();
    expect(standsPlain(page.node)).toBe(true);
    expect(page.node.textContent).not.toContain('could not be drawn');
    expect(moved).toHaveBeenCalledTimes(1);
    page.update(stateOf());
    await settle();
    expect(standsThemed(page.node)).toBe(true);
    expect(moved).toHaveBeenCalledTimes(2);
  });
});

// ------------------------------------------------------------------------------------------------------------ the spots

/** A state with every notice the base gives: out of date, the Mac marked, heavy, and an answer not delivered. */
const noticed = () => {
  const everything = madeUpDays()[6]!;
  useDay(everything);
  return everything.state;
};

describe('the spots', () => {
  it('have the goal bar in goal, the panel in panel, and nothing in strip or in a quiet notices', async () => {
    const state = stateOf();
    const page = await open({ state });
    expect(standsThemed(page.node)).toBe(true);
    expect([...spot(page.node, 'goal').children].map((c) => c.outerHTML)).toEqual([goalBar(goalView(state), { link: true })!.outerHTML]);
    const given = spot(page.node, 'panel').innerHTML;
    expect(spot(page.node, 'panel').querySelector('article')!.getAttribute('data-item')).toBe('g0-0');
    expect(spot(page.node, 'strip').childNodes).toHaveLength(0);
    expect(spot(page.node, 'notices').textContent).toBe('');
    expect(given).toBe(plainOf(state).querySelector('.plain-panel')!.outerHTML);
  });

  it('have the notices in the plain home\'s words: heavy first, then out of date, the Mac, and not delivered', async () => {
    const state = noticed();
    const page = await open({ state });
    const stale = staleEl(state as never, NOW)!;
    const mac = macLine(state as never, NOW)!;
    expect(mac.marked).toBe(true);
    const notices = spot(page.node, 'notices');
    const parts = ['a[href="#/heavy/a"]', '.stale', '.mac-line', '.plain-attention'].map((s) => notices.querySelector(s)!);
    expect(parts.every((p) => p !== null)).toBe(true);
    for (let i = 1; i < parts.length; i++) {
      expect(parts[i - 1]!.compareDocumentPosition(parts[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(notices.textContent).toBe(
      [(heavyHomeSection(state as never) as Element).textContent, stale.textContent, mac.text, '1 not delivered'].join(''),
    );
    expect(parts[1]!.outerHTML).toBe(stale.outerHTML);
    expect(parts[2]!.querySelector('strong')!.textContent).toBe(mac.text);
    expect(spot(page.node, 'panel').textContent).not.toContain('not delivered');
    expect(spot(page.node, 'panel').textContent).not.toContain('Mac ');
  });

  it('leave a Mac line that is not marked out of the notices', async () => {
    const state = stateOf({ mac: { seenAt: '2026-12-23T01:59:00.000Z', wake: 'on' } });
    const page = await open({ state });
    expect(spot(page.node, 'notices').textContent).toBe('');
  });

  it('are kept as they are by a refresh that changes nothing, and so is what is in them', async () => {
    const state = noticed();
    const page = await open({ state });
    const spots = SPOT_NAMES.map((n) => spot(page.node, n));
    const inside = spots.map((s) => [...s.childNodes]);
    moved.mockClear();
    page.update(structuredClone(state));
    expect(standsThemed(page.node)).toBe(true);
    spots.forEach((s, i) => {
      expect(spot(page.node, SPOT_NAMES[i]!)).toBe(s);
      expect([...s.childNodes]).toHaveLength(inside[i]!.length);
      [...s.childNodes].forEach((child, k) => expect(child, SPOT_NAMES[i]).toBe(inside[i]![k]));
    });
    expect(moved).not.toHaveBeenCalled();
    expect(page.theme.made.homes).toBe(1);
    expect(page.theme.made.updates).toHaveLength(1);
  });

  it('have only what changed replaced, and the theme is told with a new view', async () => {
    const state = stateOf();
    const page = await open({ state });
    const goal = spot(page.node, 'goal').firstElementChild!;
    const panel = spot(page.node, 'panel');
    page.update(fewer(state));
    expect(spot(page.node, 'panel')).toBe(panel);
    expect(panel.textContent).toContain('8 decisions');
    expect(panel.children).toHaveLength(1);
    expect(spot(page.node, 'goal').firstElementChild).toBe(goal);
    expect(page.theme.made.updates.at(-1)!.count.left).toBe(8);
    expect(page.theme.made.updates.at(-1)).not.toBe(page.theme.made.views[0]);
  });

  it("start the answer buttons' guard again when the notices change", async () => {
    const state = stateOf();
    const page = await open({ state });
    moved.mockClear();
    page.update({ ...state, mac: { seenAt: FRESH, wake: 'off' } });
    expect(spot(page.node, 'notices').textContent).toContain('Mac ');
    expect(moved).toHaveBeenCalledTimes(1);
    page.update(state);
    expect(spot(page.node, 'notices').textContent).toBe('');
    expect(moved).toHaveBeenCalledTimes(2);
  });

  it('keep the focus on the same link, without scrolling, when what holds it is replaced', async () => {
    const state = stateOf();
    const page = await open({ state });
    const old = link(spot(page.node, 'panel'), '#/list')!;
    old.focus();
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    page.update(fewer(state));
    const next = link(spot(page.node, 'panel'), '#/list')!;
    expect(next).not.toBe(old);
    expect(document.activeElement).toBe(next);
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    focus.mockRestore();
  });

  it('leave the focus where it is when nothing round it changed', async () => {
    const state = stateOf();
    const page = await open({ state });
    const goal = link(spot(page.node, 'goal'), '#/plan')!;
    goal.focus();
    page.update(fewer(state));
    expect(document.activeElement).toBe(goal);
  });

  it('are filled again at the next refresh after a theme has emptied them', async () => {
    const state = stateOf();
    const page = await open({ state });
    for (const name of ['goal', 'panel']) spot(page.node, name).replaceChildren();
    page.update(structuredClone(state));
    expect(standsThemed(page.node)).toBe(true);
    expect(link(spot(page.node, 'goal'), '#/plan')).not.toBeNull();
    expect(link(spot(page.node, 'panel'), '#/list')).not.toBeNull();
  });
});

it("one notice in the place of another starts the answer buttons' guard again, as many as there are", async () => {
  const state = stateOf();
  const page = await open({ state: { ...state, mac: { seenAt: FRESH, wake: 'off' } } });
  const notices = spot(page.node, 'notices');
  expect([notices.childNodes.length, notices.firstElementChild!.matches('.mac-line')]).toEqual([1, true]);
  moved.mockClear();
  page.update({ ...state, receivedAt: '2026-12-20T00:00:00Z' });
  expect([notices.childNodes.length, notices.firstElementChild!.matches('.stale')]).toEqual([1, true]);
  expect(moved).toHaveBeenCalledTimes(1);
});

describe('a theme that leaves in the notices what is no element', () => {
  it.each([
    ['words', () => document.createTextNode('Quiet here')],
    ['a comment', () => document.createComment('quiet')],
  ])('%s: it stands on, the notice takes the place, and the guard starts again', async (_name, left) => {
    const state = stateOf();
    const page = await open({ state });
    const notices = spot(page.node, 'notices');
    notices.replaceChildren(left());
    moved.mockClear();
    page.update({ ...state, mac: { seenAt: FRESH, wake: 'off' } });
    expect(standsThemed(page.node)).toBe(true);
    expect(notices.childNodes).toHaveLength(1);
    expect(notices.firstElementChild!.matches('.mac-line')).toBe(true);
    expect(moved).toHaveBeenCalledTimes(1);
    // Not put out for the rest of the load either.
    page.show(state);
    await settle();
    expect(standsThemed(page.node)).toBe(true);
  });
});

describe('a theme whose update empties its spots', () => {
  it('has them filled all the same', async () => {
    const page = await open({ made: { updateEmpties: 'panel' } });
    page.update(fewer(stateOf()));
    expect(standsThemed(page.node)).toBe(true);
    expect(spot(page.node, 'panel').textContent).toContain('8 decisions');
    page.update(fewer(stateOf()));
    expect(spot(page.node, 'panel').textContent).toContain('8 decisions');
  });

  it("starts the answer buttons' guard again only when the notices changed", async () => {
    const state = noticed();
    const page = await open({ state, made: { updateEmpties: 'notices' } });
    moved.mockClear();
    page.update(structuredClone(state));
    expect(spot(page.node, 'notices').textContent).toContain('1 not delivered');
    expect(moved).not.toHaveBeenCalled();
    page.update({ ...state, mac: { seenAt: '2026-12-23T01:59:00.000Z', wake: 'on' } });
    expect(spot(page.node, 'notices').textContent).not.toContain('Mac ');
    expect(moved).toHaveBeenCalledTimes(1);
  });
});

describe('the focus over the swap of the homes', () => {
  const focused = (node: Element, href: string) => {
    expect(document.activeElement).toBe(link(node, href));
    expect(document.activeElement!.getAttribute('href')).toBe(href);
  };

  it("stays on the same link as the plain home gives way to the theme's", async () => {
    const wait = later();
    const theme = madeUpTheme();
    const page = await open({ load: () => wait.promise });
    link(page.node, '#/list')!.focus();
    wait.give(theme.module);
    await settle();
    expect(standsThemed(page.node)).toBe(true);
    focused(page.node, '#/list');
  });

  it.each([
    ['', {}],
    [", though the theme's leave empties its node", { leaveEmpties: true }],
  ] as [string, MadeOver][])('stays on the same link as the plain home comes back after a failure%s', async (_case, over) => {
    const page = await open({ made: { updateThrowsAt: 1, ...over } });
    link(page.node, '#/list')!.focus();
    page.update(stateOf());
    failed(page.node, page.name);
    focused(page.node, '#/list');
  });
});

// ------------------------------------------------------------------------------------------------ the view and the tools

const everyValue = (value: unknown): unknown[] =>
  typeof value !== 'object' || value === null ? [value] : [value, ...Object.values(value).flatMap(everyValue)];
const keysOf = (value: unknown): string[] =>
  typeof value !== 'object' || value === null ? [] : [...Object.keys(value), ...Object.values(value).flatMap(keysOf)];

describe('what a theme is given', () => {
  const asked = () => stateOf({ answering: ANSWERING_ON, liveAnswers: [], rpId: 'dash.example.test', me: { label: 'Me', owner: true } });

  it('is the view of the day, frozen right through', async () => {
    const state = asked();
    const page = await open({ state });
    const view = page.theme.made.views[0]!;
    expect(view).toEqual({ ...dayView(state as never, NOW), at: 'g0-0' });
    for (const value of everyValue(view)) expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(state)).toBe(false);
    expect(Object.isFrozen(state.display)).toBe(false);
  });

  it('holds no state, key or function', async () => {
    const state = asked();
    const page = await open({ state });
    const view = page.theme.made.views[0]!;
    for (const value of everyValue(view)) {
      expect(typeof value).not.toBe('function');
      for (const own of [state, state.display, state.display.items, state.display.groups, state.answering]) expect(value).not.toBe(own);
    }
    for (const key of ['display', 'answering', 'trustedKey', 'fingerprint', 'rpId', 'me', 'receivedAt', 'act', 'entries']) {
      expect(keysOf(view)).not.toContain(key);
    }
    const text = JSON.stringify(view);
    for (const secret of ['abcdefghijklmnopqrst', 'dash.example.test']) expect(text).not.toContain(secret);
  });

  it('is the links, the drawing, the icons, and no other tool', async () => {
    const page = await open();
    const tools = page.theme.made.tools[0]!;
    expect(Object.keys(tools).sort()).toEqual(['draw', 'icon', 'link', 'reduced', 'say', 'select']);
    for (const name of ['plan', 'list', 'decided', 'settings', 'tokens']) expect(tools.link(name)).toBe('#/' + name);
    for (const other of ['run', 'home', 'chat', '', '#/plan', 'toString', '__proto__', 'constructor']) expect(tools.link(other)).toBeNull();
    expect(tools.draw).toBe(draw);
    expect(tools.icon('plan').getAttribute('class')).toContain('plain-icon');
  });

  it('has `say` write into one polite live region of the base', async () => {
    const page = await open();
    const tools = page.theme.made.tools[0]!;
    const regions = () => [...document.querySelectorAll('[aria-live="polite"]')];
    // The base's announcer clears its region, then writes a gap later, and takes the next word a gap after that.
    const spoken = () => vi.advanceTimersByTimeAsync(ANNOUNCE_GAP_MS * 3);
    tools.say('One moved');
    await spoken();
    const region = regions().find((r) => r.textContent === 'One moved')!;
    expect(region).toBeDefined();
    expect(region.closest('.made-panel, .made-goal, .made-notices, .made-strip')).toBeNull();
    tools.say('Two moved');
    await spoken();
    expect(region.isConnected).toBe(true);
    expect(region.textContent).toBe('Two moved');
    expect(regions().filter((r) => r.textContent!.includes('moved'))).toEqual([region]);
    tools.say('<b>as text</b>');
    await spoken();
    expect(region.textContent).toBe('<b>as text</b>');
    expect(region.querySelector('b')).toBeNull();
    page.update(fewer(asked()));
    expect(region.isConnected).toBe(true);
    expect(region.textContent).toBe('<b>as text</b>');
  });

  it('has `reduced` ask for less motion at each call', async () => {
    const page = await open();
    const tools = page.theme.made.tools[0]!;
    let less = true;
    const asked: string[] = [];
    const media = vi.spyOn(window, 'matchMedia').mockImplementation(((query: string) => (asked.push(query), { matches: less })) as never);
    expect(tools.reduced()).toBe(true);
    less = false;
    expect(tools.reduced()).toBe(false);
    expect(asked).toEqual(['(prefers-reduced-motion: reduce)', '(prefers-reduced-motion: reduce)']);
    media.mockRestore();
  });

  it('has `select` stand a waiting decision in the panel, and do nothing for any other id', async () => {
    location.hash = '';
    const state = stateOf({ holds: ['g0-1'] });
    useAnsweredNow((id) => id === 'g0-2');
    const page = await open({ state });
    const tools = page.theme.made.tools[0]!;
    const stands = () => spot(page.node, 'panel').querySelector('article')!.getAttribute('data-item');
    for (const id of ['gone', 'g0-2', '', 'toString']) {
      tools.select(id);
      expect([stands(), location.hash], id).toEqual(['g0-0', '']);
    }
    tools.select('g0-3');
    expect([stands(), location.hash]).toEqual(['g0-3', '']);
    // A decision put off is still waiting.
    tools.select('g0-1');
    expect([stands(), location.hash]).toEqual(['g0-1', '']);
  });
});

describe('the tools of a home that was left', () => {
  it('has `select` do nothing', async () => {
    location.hash = '';
    const page = await open();
    page.mounted.leave();
    page.theme.made.tools[0]!.select('g0-3');
    expect(location.hash).toBe('');
  });
});

// ---------------------------------------------------------------------------------------------------------- what fails

describe('a theme that fails as it is drawn', () => {
  const rejects = async () => {
    throw new Error('no file');
  };
  const atOnce = () => {
    throw new Error('no file');
  };
  const BROKEN: [string, { made?: MadeOver; load?: () => Promise<unknown> }][] = [
    ['its home throws', { made: { homeThrows: true } }],
    ...SPOT_NAMES.map((n): [string, { made: MadeOver }] => [`the spot ${n} is missing`, { made: { without: n } }]),
    ['a spot is no element', { made: { notElement: 'goal' } }],
    ['it gives no node', { made: { noNode: true } }],
    ['a spot was never put into the node', { made: { detached: 'panel' } }],
    ['a spot is the node itself', { made: { isNode: 'strip' } }],
    ['one element is two spots', { made: { shared: ['panel', 'goal'] } }],
    ['one spot is inside another', { made: { inside: ['notices', 'panel'] } }],
    ['its module does not load', { load: rejects }],
    ['asking for its module throws', { load: atOnce as () => Promise<unknown> }],
    ['its module has no home', { load: async () => ({ default: Object.freeze({}) }) }],
  ];
  it.each(BROKEN)('gives the plain home with the line, and is not asked for again: %s', async (_case, o) => {
    const state = stateOf();
    const page = await open({ ...o, state });
    failed(page.node, page.name);
    expect(page.mounted.node).toBe(page.node);
    const asked = page.load.mock.calls.length;
    page.update(fewer(state));
    failed(page.node, page.name);
    expect(plainIn(page.node)!.textContent).toContain('8 decisions');
    // The next visit of this load.
    page.mounted.leave();
    const again = page.show(state);
    failed(again.node, page.name);
    await settle();
    failed(again.node, page.name);
    expect(page.load.mock.calls.length).toBe(asked);
  });

  it('says it in these words', async () => {
    const page = await open({ name: 'Harbour', made: { homeThrows: true } });
    expect(page.node.textContent).toContain('Harbour could not be drawn. Everything is here.');
  });

  it('by an update that takes a spot out of the node', async () => {
    const page = await open({ made: { updateRemoves: 'panel' } });
    expect(standsThemed(page.node)).toBe(true);
    page.update(fewer(stateOf()));
    failed(page.node, page.name);
    expect(plainIn(page.node)!.textContent).toContain('8 decisions');
    expect(page.theme.made.leaves).toBe(1);
  });

  it('by a throw on the third update: the plain home takes its place, once', async () => {
    const state = stateOf();
    const page = await open({ state, made: { updateThrowsAt: 3 } });
    page.update(structuredClone(state));
    page.update(structuredClone(state));
    expect(standsThemed(page.node)).toBe(true);
    moved.mockClear();
    // The last one: the decision on the panel stays, so nothing but the change of homes moves anything.
    const newest = fewerLast(state);
    page.update(newest);
    failed(page.node, page.name);
    expect(plainIn(page.node)!.textContent).toContain('8 decisions');
    expect(page.mounted.node).toBe(page.node);
    expect(moved).toHaveBeenCalledTimes(1);
    expect(page.theme.made.leaves).toBe(1);
    page.update(fewerLast(newest));
    expect(page.theme.made.leaves).toBe(1);
    failed(page.node, page.name);
    expect(plainIn(page.node)!.textContent).toContain('7 decisions');
    expect(page.theme.made.updates).toHaveLength(3);
    // The plain home that came back follows an answer too, and keeps its line.
    useAnsweredNow((id) => id === 'g0-6');
    answeringChanged();
    failed(page.node, page.name);
    expect(plainIn(page.node)!.textContent).toContain('1 sending');
  });

  it('by a throw on an update, with a leave that throws too: swallowed', async () => {
    const page = await open({ made: { updateThrowsAt: 1, leaveThrows: true } });
    expect(() => page.update(stateOf())).not.toThrow();
    failed(page.node, page.name);
    expect(page.theme.made.leaves).toBe(1);
  });

  it('by a throw on an update after an answer', async () => {
    const page = await open({ made: { updateThrowsAt: 1 } });
    useAnsweredNow((id) => id === 'g0-0');
    answeringChanged();
    failed(page.node, page.name);
    expect(plainIn(page.node)!.textContent).toContain('8 decisions');
  });

  it('by a module that has not come after 4 seconds, which changes nothing when it does', async () => {
    const wait = later();
    const theme = madeUpTheme();
    const page = await open({ load: () => wait.promise });
    await vi.advanceTimersByTimeAsync(3999);
    expect(standsPlain(page.node)).toBe(true);
    expect(page.node.textContent).not.toContain('could not be drawn');
    moved.mockClear();
    await vi.advanceTimersByTimeAsync(1);
    failed(page.node, page.name);
    expect(moved).toHaveBeenCalledTimes(1);
    const before = page.node.innerHTML;
    wait.give(theme.module);
    await settle();
    expect(page.node.innerHTML).toBe(before);
    expect(theme.made.homes).toBe(0);
    page.mounted.leave();
    failed(page.show(stateOf()).node, page.name);
    expect(page.load).toHaveBeenCalledTimes(1);
  });

  it('by the wait it was given', async () => {
    const page = await open({ load: () => new Promise(() => {}), wait: 100 });
    await vi.advanceTimersByTimeAsync(99);
    expect(page.node.textContent).not.toContain('could not be drawn');
    await vi.advanceTimersByTimeAsync(1);
    failed(page.node, page.name);
  });

  it('not by a module that came in time, however long the home then stays', async () => {
    const wait = later();
    const theme = madeUpTheme();
    const page = await open({ load: () => wait.promise });
    await vi.advanceTimersByTimeAsync(3999);
    wait.give(theme.module);
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(standsThemed(page.node)).toBe(true);
    expect(page.node.textContent).not.toContain('could not be drawn');
  });

  it('keeps a module that arrives after the principal has left, for their return, and mounts nothing', async () => {
    const wait = later();
    const theme = madeUpTheme();
    const page = await open({ load: () => wait.promise });
    page.mounted.leave();
    document.body.replaceChildren();
    const left = page.node.innerHTML;
    moved.mockClear();
    wait.give(theme.module);
    await settle();
    expect(theme.made.homes).toBe(0);
    expect(page.node.innerHTML).toBe(left);
    expect(moved).not.toHaveBeenCalled();
    const again = page.show(stateOf());
    expect(standsThemed(again.node)).toBe(true);
    expect(theme.made.homes).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(standsThemed(again.node)).toBe(true);
  });

  it('by a leave that throws: nothing to draw, and the next visit is plain with the line', async () => {
    const page = await open({ made: { leaveThrows: true } });
    expect(() => page.mounted.leave()).not.toThrow();
    expect(page.theme.made.leaves).toBe(1);
    const again = page.show(stateOf());
    failed(again.node, page.name);
    await settle();
    expect(page.theme.made.homes).toBe(1);
    expect(page.load).toHaveBeenCalledTimes(1);
  });
});

describe('a plain home that throws at its first draw', () => {
  it('is over: the throw goes out, and the module that comes later draws nothing and leaves the refresh alone', async () => {
    const wait = later();
    const theme = madeUpTheme();
    const { themedHome } = await import(/* @vite-ignore */ MOUNT_JS);
    const make = themedHome({ name: newName(), load: () => wait.promise });
    const state = stateOf();
    const broken = new Error('the first draw broke');
    let reads = 0;
    const once = Object.defineProperty({ ...state }, 'display', {
      get: () => {
        if (++reads === 1) throw broken;
        return state.display;
      },
    });
    expect(() => make(once, ctxOf())).toThrow(broken);
    const refresh = vi.fn();
    setHomeRefresh(refresh);
    moved.mockClear();
    wait.give(theme.module);
    await settle();
    expect(theme.made.homes).toBe(0);
    expect(moved).not.toHaveBeenCalled();
    answeringChanged();
    expect(refresh).toHaveBeenCalledTimes(1);
    // The next visit has the theme all the same.
    expect(standsThemed(make(state, ctxOf()).node)).toBe(true);
  });
});

describe("a theme's move", () => {
  const card = () => document.createElement('article');
  const broken = () =>
    vi.fn((_kind: string, _node: Element) => {
      throw new Error('move broke');
    });
  let todays: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    todays = vi.spyOn(realMotion, 'move').mockImplementation(() => {});
  });
  afterEach(() => {
    todays.mockRestore();
  });

  it('moves what the page moves', async () => {
    const own = vi.fn();
    await open({ made: { move: { move: own } } });
    const node = card();
    move('forward', node);
    move('strip-in', node);
    expect(own.mock.calls).toEqual([['forward', node], ['strip-in', node]]);
    expect(todays).not.toHaveBeenCalled();
  });

  it('stays plugged when the principal goes from the home to a card', async () => {
    const own = vi.fn();
    const page = await open({ made: { move: { move: own } } });
    page.mounted.leave();
    move('forward', card());
    expect(own).toHaveBeenCalledTimes(1);
  });

  it("takes today's place back at the next update", async () => {
    const own = vi.fn();
    const page = await open({ made: { move: { move: own } } });
    useMotion(realMotion);
    page.update(stateOf());
    move('forward', card());
    expect(own).toHaveBeenCalledTimes(1);
    expect(todays).not.toHaveBeenCalled();
  });

  it("that throws gives the plain home with the line, and the next move is today's", async () => {
    const own = broken();
    const page = await open({ made: { move: { move: own } } });
    moved.mockClear();
    expect(() => move('forward', card())).not.toThrow();
    await settle();
    failed(page.node, page.name);
    expect(moved).toHaveBeenCalledTimes(1);
    expect(page.theme.made.leaves).toBe(1);
    // The move that threw is not made up for.
    expect(todays).not.toHaveBeenCalled();
    const node = card();
    move('back', node);
    expect(own).toHaveBeenCalledTimes(1);
    expect(todays.mock.calls).toEqual([['back', node]]);
  });

  it('that throws, with a leave that throws too, is swallowed', async () => {
    const page = await open({ made: { move: { move: broken() }, leaveThrows: true } });
    expect(() => move('forward', card())).not.toThrow();
    await settle();
    failed(page.node, page.name);
    expect(page.theme.made.leaves).toBe(1);
  });

  it('that throws once the principal has left is found at their return', async () => {
    const page = await open({ made: { move: { move: broken() } } });
    page.mounted.leave();
    move('forward', card());
    move('back', card());
    expect(todays).toHaveBeenCalledTimes(1);
    const again = page.show(stateOf());
    failed(again.node, page.name);
    expect(page.load).toHaveBeenCalledTimes(1);
    expect(page.theme.made.leaves).toBe(1);
  });

  it("of another theme's home stays when an old theme's leave throws as that home stands", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const old = await open({ made: { move: { move: first }, leaveThrows: true } });
    await open({ made: { move: { move: second } } });
    old.mounted.leave();
    move('forward', card());
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(todays).not.toHaveBeenCalled();
  });

  it("is off again when the theme fails elsewhere: the next move is today's", async () => {
    const own = vi.fn();
    const page = await open({ made: { move: { move: own }, updateThrowsAt: 1 } });
    page.update(stateOf());
    failed(page.node, page.name);
    move('forward', card());
    expect(own).not.toHaveBeenCalled();
    expect(todays).toHaveBeenCalledTimes(1);
  });

  it('that a theme does not give leaves the motion as it was', async () => {
    const before = vi.fn();
    useMotion({ move: before });
    await open();
    move('forward', card());
    expect(before).toHaveBeenCalledTimes(1);
  });
});

// -------------------------------------------------------------------------------------------------------------- leaving

describe('a home that is left', () => {
  const added: [EventTarget, string, any][] = [];
  const go = async (hash: string) => {
    if (location.hash === hash) return;
    const moved = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
    location.hash = hash;
    await moved;
    await settle();
  };
  beforeEach(() => {
    for (const target of [window, document] as EventTarget[]) {
      const real = target.addEventListener.bind(target);
      vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
        if (fn !== null) added.push([target, type, fn]);
        real(type, fn, o);
      }) as never);
    }
    vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  });
  afterEach(() => {
    for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
    vi.restoreAllMocks();
  });

  it("calls the theme's leave once when the principal goes elsewhere, and not again", async () => {
    await go('#/');
    const theme = madeUpTheme();
    const { themedHome } = await import(/* @vite-ignore */ MOUNT_JS);
    const state = stateOf();
    const fetcher = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? state : {}) });
    const main = document.createElement('main');
    main.id = 'app';
    document.body.replaceChildren(main);
    const home = themedHome({ name: newName(), load: async () => theme.module });
    await (openPage as any)(fetcher, () => {}, [], { screens: { home } });
    await settle();
    expect(standsThemed(main)).toBe(true);
    expect(theme.made.leaves).toBe(0);
    await go('#/list');
    expect(theme.made.leaves).toBe(1);
    await go('#/decided');
    await go('#/tokens');
    expect(theme.made.leaves).toBe(1);
    await go('#/');
    expect(standsThemed(main)).toBe(true);
    expect(theme.made.homes).toBe(2);
    expect(theme.made.leaves).toBe(1);
  });

  it('is not drawn again by an answer', async () => {
    const page = await open();
    page.mounted.leave();
    const before = page.node.innerHTML;
    useAnsweredNow((id) => id === 'g0-0');
    answeringChanged();
    expect(page.theme.made.updates).toHaveLength(0);
    expect(page.node.innerHTML).toBe(before);
  });
});

// ------------------------------------------------------------------------------------------------ the plain home's line

describe("the plain home's line for a failed theme", () => {
  const LINE = 'Made could not be drawn. Everything is here.';
  const withLine = (state: unknown) => (mountedHome as any)(state, ctxOf(), LINE);

  it('stands under its head on every draw', () => {
    const state = stateOf();
    const home = withLine(state);
    document.body.replaceChildren(home.node);
    const under = () => home.node.querySelector('.plain-head')!.nextElementSibling!.textContent;
    expect(under()).toBe(LINE);
    home.update(fewer(state), ctxOf());
    expect(under()).toBe(LINE);
    useAnsweredNow((id) => id === 'g0-3');
    answeringChanged();
    expect(under()).toBe(LINE);
    expect(home.node.textContent!.split(LINE)).toHaveLength(2);
  });

  it('is there without a display too', () => {
    expect(withLine(noDisplay()).node.textContent).toContain(LINE);
  });

  it('is not there without the third argument', () => {
    const home = mountedHome(stateOf() as never, ctxOf());
    expect(home.node.textContent).not.toContain('could not be drawn');
    expect(home.node.querySelector('.plain-head')!.nextElementSibling!.matches('.plain-bar')).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------------------- answers

describe('an answer changes the home without a draw of the router\'s', () => {
  const T0 = new Date('2026-12-02T22:00:00Z');
  const AT = '2026-12-02T21:59:00Z';
  const FIRST = 'Which colour for the submit button?';
  let reads: number;
  let net: ReturnType<typeof fakeFetch>;
  const added: [EventTarget, string, any][] = [];
  const app = () => document.getElementById('app')!;
  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };
  const state = () => answeringState({ display: { ...exampleDisplayV2, built: { ...exampleDisplayV2.built, at: AT } }, receivedAt: AT });

  beforeEach(async () => {
    reads = 0;
    for (const target of [window, document] as EventTarget[]) {
      const real = target.addEventListener.bind(target);
      vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
        if (fn !== null) added.push([target, type, fn]);
        real(type, fn, o);
      }) as never);
    }
    vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
    vi.setSystemTime(T0);
    resetHoldState();
    resetCardState();
    resetCardLines();
    useAnsweredNow(answeredNow, unsettledAway);
    useAnswerPhase(answerPhase);
    useNeedsYou(needsYou);
    useIdbFactory(fakeIdb().factory as never);
    net = fakeFetch();
    vi.stubGlobal('fetch', net.fetcher);
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(MODES[0]!), answeringChanged });
    // With answering plugged in, so that the panel's card draws its line of the answer.
    const answering = await fakeDeps();
    answering.deps.give = holdAnswer;
    answering.deps.lineFor = lineFor;
    useAnswering(answering.deps);
    location.hash = '';
    const main = document.createElement('main');
    main.id = 'app';
    document.body.replaceChildren(main);
  });
  afterEach(() => {
    for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
    resetHoldState();
    useHold(null);
    resetCardState();
    resetCardLines();
    useAnswering(null);
    useIdbFactory(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const openWith = async (home: unknown) => {
    const fetcher = async (url: string) => {
      if (url === '/api/state') reads += 1;
      return { ok: true, status: 200, json: async () => (url === '/api/state' ? state() : {}) };
    };
    await (openPage as any)(fetcher, () => {}, [{}, {}, {}, holdSlot, {}, {}], { screens: { home } });
    await advance(0);
  };
  /** `n` makes the answer's id: each answer of a case has its own. */
  const answer = async (n: number, wait?: number) => {
    expect(await holdAnswer(signedFor(itemById('v2-confirm'), 'proposed', MODES[0]!, n), wait)).toEqual({ ok: true });
    await advance(600);
  };
  const undo = async () => {
    const button = app().querySelector('.plain-panel button.held-undo')!;
    expect(button, 'Undo in the panel').not.toBeNull();
    button.dispatchEvent(new Event('click', { bubbles: true }));
    await advance(0);
  };
  const shows = (count: number, question: string, notDelivered: boolean) => {
    const list = app().querySelector('a[href="#/list"]')!;
    expect(list.textContent).toContain(`${count} decisions`);
    expect(app().querySelector('.plain-panel h2.question')!.textContent).toBe(question);
    expect(app().textContent!.includes('1 not delivered')).toBe(notDelivered);
  };

  /** What the panel says of the answer to its decision, and whether it offers Undo. */
  const panelSays = () => [
    [...app().querySelectorAll('.plain-panel .answer-rows p')].map((p) => p.textContent).join('|'),
    app().querySelector('.plain-panel .answer-bar button.held-undo') !== null,
  ];

  /** Given, undone, and given again and refused by the site. */
  const story = async (check: () => void) => {
    const start = reads;
    shows(5, FIRST, false);
    expect(panelSays()).toEqual(['', false]);
    await answer(1);
    // While the answer is on its way the panel stays on its decision, where the needs block went on to the next.
    shows(4, FIRST, false);
    expect(panelSays()).toEqual(['Sending in 60 s · Undo. If your phone does not send it, this page says so when you come back.', true]);
    check();
    await undo();
    shows(5, FIRST, false);
    expect(panelSays()).toEqual(['Undone. Nothing was sent.', false]);
    check();
    // The second answer this case sends is refused at once. The word is one the card keeps its Confirm for; `rev` would
    // wait for a draw of the router's.
    net.answers[1] = { status: 400, body: { error: 'bad-request' } };
    await answer(2);
    shows(5, FIRST, true);
    expect(panelSays()).toEqual(['Not delivered: the site refused it (the site could not read it) Dismiss', false]);
    check();
    expect(reads).toBe(start);
  };

  const themed = async (made: MadeOver = {}) => {
    const theme = madeUpTheme(made);
    const { themedHome } = await import(/* @vite-ignore */ MOUNT_JS);
    await openWith(themedHome({ name: newName(), load: async () => theme.module }));
    return theme;
  };

  it('given, undone and refused, on the plain home: the story these cases tell', async () => {
    await openWith(mountedHome);
    await story(() => {});
  });

  it("given, undone and refused, in the theme's home: the spots follow, and the theme is told", async () => {
    const theme = await themed();
    expect(standsThemed(app())).toBe(true);
    await story(() => {
      expect(standsThemed(app())).toBe(true);
      const view = theme.made.updates.at(-1)!;
      expect(spot(app(), 'panel').textContent).toContain(`${view.count.left} decisions`);
      expect(view.at).toBe('v2-confirm');
      expect(spot(app(), 'panel').querySelector('h2.question')!.textContent).toBe(FIRST);
      expect(spot(app(), 'notices').textContent!.includes('not delivered')).toBe(view.failed !== null);
      expect(Object.isFrozen(view)).toBe(true);
    });
    expect(theme.made.homes).toBe(1);
  });

  it("the panel's own decision goes at the refresh in which the theme's draw throws: nothing is sent for the old, then the new", async () => {
    const mode = MODES[0]!;
    // No layout here: every part is 100 px high, so the panel takes its decision as short and draws the answers.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ top: 0, height: 100 }) as DOMRect);
    // The page's own guard, which the spy of the other cases stands in for.
    useAboveMoved(restartGuard);
    const signing = await fakeDeps({ current: { session: ID(900), mode: mode.mode, until: mode.until }, signs: Array(4).fill(SIG) });
    let n = 0;
    signing.deps.prepareAnswer = async (id: string, display: any) => fullPreparedFor(display.items.find((i: any) => i.id === id), mode, ++n);
    signing.deps.give = holdAnswer;
    signing.deps.lineFor = lineFor;
    useAnswering(signing.deps);
    const all = state();
    let shown = { ...all, answering: { ...all.answering, mode: mode.mode, undoWait: 60 } };
    const made: MadeOver = {};
    const theme = madeUpTheme(made);
    const { themedHome } = await import(/* @vite-ignore */ MOUNT_JS);
    const name = newName();
    const fetcher = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? shown : {}) });
    const home = themedHome({ name, load: async () => theme.module });
    const page = await (openPage as any)(fetcher, () => {}, [{}, {}, {}, holdSlot, {}, {}], { screens: { home } });
    await advance(600);
    const panel = () => app().querySelector('.plain-panel')!;
    const answer = () => panel().querySelector<HTMLButtonElement>('.plain-answers button[data-key="proposed"]');
    const next = () => [...panel().querySelectorAll('button')].find((b) => b.textContent === 'Next');
    const press = async (b: Element | null | undefined) => {
      expect(b, 'the control').toBeTruthy();
      b!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await advance(0);
    };
    const sent = () => net.calls.filter((c) => c.url === '/api/answers').map((c) => c.body.answer);
    const signed = () => signing.log.filter((x) => x.startsWith('sign:')).length;
    expect(standsThemed(app())).toBe(true);
    const old = answer()!;
    expect(old, 'an answer to the first').not.toBeNull();

    made.updateThrowsAt = 1;
    shown = {
      ...shown,
      receivedAt: '2026-12-02T21:59:30Z',
      display: { ...shown.display, items: shown.display.items.filter((i: any) => i.id !== 'v2-confirm') },
    };
    await page.refresh();
    await advance(0);
    failed(app(), name);
    expect(panel().querySelector('.screen-line')!.textContent).toBe('That one is no longer waiting.');
    expect(answer()).toBeNull();
    // At once: neither the old answer nor the control that stands now does anything.
    await press(old);
    await press(next());
    expect(panel().querySelector('article.run-card'), 'the guard has started again').toBeNull();

    await advance(600);
    await press(next());
    const card = panel().querySelector('article.run-card')!;
    expect(card.getAttribute('data-item')).toBe('v2-tap');
    // At once, on the place of the old answer.
    await press(answer());
    expect(signed()).toBe(0);

    await advance(600);
    const words = answer()!.querySelector('.option-text')!.textContent;
    await press(answer());
    for (let i = 0; i < 700 && sent().length === 0; i++) await advance(100);
    expect(sent().map((a) => [a.item, a.text])).toEqual([['v2-tap', words]]);
    expect(words).toBe(itemById('v2-tap').fields.find((f) => f.name === 'proposal')!.text);
    expect(signed()).toBe(1);
  });

  it('still reaches the theme after the plain home has stood in between', async () => {
    const theme = madeUpTheme();
    const { themedHome } = await import(/* @vite-ignore */ MOUNT_JS);
    const make = themedHome({ name: newName(), load: async () => theme.module });
    const mounted = make(state(), ctxOf({ now: T0 }));
    app().append(mounted.node);
    await advance(0);
    mounted.update({ ...state(), display: null }, ctxOf({ now: T0 }));
    await advance(0);
    expect(standsPlain(app())).toBe(true);
    mounted.update(state(), ctxOf({ now: T0 }));
    await advance(0);
    expect(standsThemed(app())).toBe(true);
    const told = theme.made.updates.length;
    useAnsweredNow((id) => id === 'v2-confirm');
    answeringChanged();
    expect(theme.made.updates.length).toBe(told + 1);
    expect(spot(app(), 'panel').textContent).toContain('4 decisions');
  });
});

// ------------------------------------------------------------------------------------------- names a theme may give

/** A theme may give a button any `data-` or `aria-` name: no part of the page may act by one. */
describe("a theme's buttons under the page's names", () => {
  const added: [EventTarget, string, any][] = [];
  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };

  beforeEach(() => {
    for (const target of [window, document] as EventTarget[]) {
      const real = target.addEventListener.bind(target);
      vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
        if (fn !== null) added.push([target, type, fn]);
        real(type, fn, o);
      }) as never);
    }
    vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
    resetHoldState();
    resetCardState();
    resetCardLines();
    useAnsweredNow(answeredNow, unsettledAway);
    useAnswerPhase(answerPhase);
    useNeedsYou(needsYou);
    useIdbFactory(fakeIdb().factory as never);
  });
  afterEach(() => {
    for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
    resetHoldState();
    useHold(null);
    resetCardState();
    resetCardLines();
    useIdbFactory(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('are pressed, clicked and given keys, and nothing is answered, signed, sent or unlocked', async () => {
    const state = answeringState();
    const net = fakeFetch();
    const calls: string[] = [];
    const fetcher = async (url: string, init?: { method?: string }) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      return { ok: true, status: 200, json: async () => (url === '/api/state' ? structuredClone(state) : {}) };
    };
    vi.stubGlobal('fetch', net.fetcher);
    const visit = fakeVisitKey(MODES[0]!);
    useHold({ fetcher: net.fetcher, visitKey: visit, answeringChanged });
    const signs = [vi.spyOn(crypto.subtle, 'sign')];
    const credentials = { get: vi.fn(async () => null), create: vi.fn(async () => null) };
    vi.stubGlobal('navigator', { credentials });

    const { data, aria } = baseNames();
    const names = [...data, ...aria];
    expect(names).toEqual(expect.arrayContaining(['data-item', 'data-screen', 'aria-pressed']));
    let id = '';
    const base = madeUpTheme();
    const theme = Object.freeze({
      home: (view: any, tools: any) => {
        const made = base.theme.home(view, tools);
        id = view.waiting[0].id;
        for (const value of [id, 'true']) {
          const one = (attrs: Record<string, string>) => kitH('button', { type: 'button', ...attrs }, 'Made');
          made.node.append(...names.map((name) => one({ [name]: value })), one(Object.fromEntries(names.map((name) => [name, value]))));
        }
        return made;
      },
    });

    location.hash = '';
    const main = document.createElement('main');
    main.id = 'app';
    document.body.replaceChildren(main);
    const { themedHome } = await import(/* @vite-ignore */ MOUNT_JS);
    const home = themedHome({ name: newName(), load: async () => ({ default: theme }) });
    await (openPage as any)(fetcher, () => {}, [{}, {}, {}, holdSlot, {}, {}], { screens: { home } });
    await advance(600);
    expect(standsThemed(main)).toBe(true);
    const buttons = [...main.querySelectorAll<HTMLButtonElement>('.made-home > button')];
    expect(id).not.toBe('');
    expect(buttons).toHaveLength((names.length + 1) * 2);

    const address = location.href;
    const started = calls.length;
    const asked = net.calls.length;
    const lock = () => [visit.drops.length, visit.current() !== null, document.querySelector('[data-screen="locked"]') !== null];
    const before = lock();
    // Nothing is done merely because such a button stands there: up to here the page asked for its state, its visit and
    // its pulse, and nothing else.
    expect([...new Set(calls.map((c) => c.replace(/\?.*/, '')))].sort()).toEqual(['GET /api/pulse', 'GET /api/state', 'POST /api/visit']);
    expect(net.calls.map((c) => c.url)).toEqual([]);
    for (const sign of [...signs, credentials.get, credentials.create]) expect(sign).not.toHaveBeenCalled();
    expect(state.display.items.filter((item: { id: string }) => answeredNow(item.id))).toEqual([]);
    expect(needsYou()).toEqual([]);
    expect(document.querySelector('.hold-strip')).toBeNull();
    const acts: [string, (b: HTMLButtonElement) => void][] = [
      [
        'pressed',
        (b) => {
          for (const type of ['pointerdown', 'touchstart', 'pointerup', 'touchend']) b.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
        },
      ],
      ['clicked', (b) => b.click()],
      ...['Enter', ' ', 'Escape','ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].map((key): [string, (b: HTMLButtonElement) => void] => [
        key,
        (b) => {
          for (const type of ['keydown', 'keyup']) b.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }));
        },
      ]),
    ];
    for (const [i, button] of buttons.entries()) {
      for (const [what, act] of acts) {
        const at = `button ${i} ${what}`;
        button.focus();
        act(button);
        await advance(600);
        // The page's own reads may go on: GET /api/state, and its wait at GET /api/pulse.
        expect(calls.slice(started).filter((c) => !/^GET \/api\/(state$|pulse\?)/.test(c)), at).toEqual([]);
        expect(net.calls.slice(asked).map((c) => c.url), at).toEqual([]);
        for (const sign of [...signs, credentials.get, credentials.create]) expect(sign, at).not.toHaveBeenCalled();
        expect(location.href, at).toBe(address);
        expect(state.display.items.filter((item: { id: string }) => answeredNow(item.id)), at).toEqual([]);
        expect(needsYou(), at).toEqual([]);
        expect(document.querySelector('.hold-strip'), at).toBeNull();
        expect(lock(), at).toEqual(before);
        expect(main.isConnected && button.isConnected, at).toBe(true);
      }
    }
  });
});

// ------------------------------------------------------------------------------------------- what every home must offer

describe('what every home must offer', () => {
  const days = madeUpDays().map((d) => [d.name, d] as const);
  const viewOf = (state: unknown) => dayView(state as never, NOW);

  it('is tried on seven made-up days', () => {
    expect(days.map(([name]) => name)).toEqual([
      'an empty day', 'one decision', 'nine in one area', '22 in 12 areas', 'all put off', 'all answered', 'everything at once',
    ]);
  });

  it('are the days their names say', () => {
    const counts = madeUpDays().map((d) => {
      useDay(d);
      const v = viewOf(d.state);
      return [v.areas.length, v.count.left, v.count.held, v.count.sending, v.heavy, v.failed?.count ?? 0, v.stale, v.mac];
    });
    expect(counts).toEqual([
      [0, 0, 0, 0, 0, 0, false, false],
      [1, 1, 0, 0, 0, 0, false, false],
      [1, 9, 0, 0, 0, 0, false, false],
      [12, 22, 0, 0, 0, 0, false, false],
      [2, 0, 3, 0, 0, 0, false, false],
      [2, 0, 0, 0, 0, 0, false, false],
      [4, 4, 1, 1, 2, 1, true, true],
    ]);
  });

  it.each(days)('is all on the plain home: %s', (_name, day) => {
    useDay(day);
    expect(offersMissing(mountedHome(day.state, ctxOf()).node, viewOf(day.state))).toEqual([]);
  });

  it.each(days)("is all on the made-up theme's home: %s", async (_name, day) => {
    useDay(day);
    const page = await open({ state: day.state });
    expect(standsThemed(page.node), 'the theme stands').toBe(true);
    expect(offersMissing(page.node, viewOf(day.state))).toEqual([]);
  });

  describe('and each line is named when its part is taken out', () => {
    const day = () => {
      const everything = madeUpDays()[6]!;
      useDay(everything);
      const view = viewOf(everything.state);
      return { view, root: mountedHome(everything.state, ctxOf()).node };
    };
    const takeOut = (selector: string) => (root: Element) => {
      const found = root.querySelectorAll(selector);
      expect(found.length, selector).toBeGreaterThan(0);
      found.forEach((el) => el.remove());
    };
    it.each([
      ['the goal', takeOut('a[href="#/plan"]'), ['1 goal']],
      ['the count and its list', takeOut('a[href="#/list"]'), ['2 count', '4 waiting']],
      ['the first decision', takeOut('article.run-card'), ['3 first']],
      ['an area with nothing new', takeOut('a[href="#/group/g1"]'), ['4 area g1']],
      ['the new mark of an area', takeOut('a[href="#/group/g0"] [aria-label="New"]'), ['6 area g0']],
      ['Decided', takeOut('a[href="#/decided"]'), ['4 Decided', '6 decided']],
      ['how many are new in Decided', takeOut('a[href="#/decided"] .plain-figure'), ['6 decided']],
      ['Settings', takeOut('a[href="#/settings"]'), ['4 Settings']],
      ['a heavy decision', takeOut('a[href="#/heavy/b"]'), ['7 heavy']],
      ['out of date', takeOut('.stale'), ['8 out of date']],
      ['the Mac', takeOut('.mac-line'), ['8 Mac']],
      ['not delivered', takeOut('.plain-attention'), ['8 not delivered']],
    ])('%s', (_name, take, lines) => {
      const { view, root } = day();
      expect(offersMissing(root, view)).toEqual([]);
      take(root);
      expect(offersMissing(root, view)).toEqual(lines);
    });

    /** The everything home with no link to the first decision or its page and no answer button, and its panel's article. */
    const shownOnly = () => {
      const { view, root } = day();
      root.querySelectorAll(`a[href="${view.first!.href}"], a[href="#/item/${view.first!.id}"], button[data-key]`).forEach((el) => el.remove());
      const card = root.querySelector('article.run-card')!;
      expect(card.getAttribute('data-item')).toBe(view.first!.id);
      expect(card.textContent).toContain(view.first!.question);
      return { view, root, card };
    };
    const answerIn = (card: Element) => {
      const box = document.createElement('div');
      const button = document.createElement('button');
      button.setAttribute('data-key', 'proposed');
      box.append(button);
      card.append(box);
      return box;
    };

    it('a panel that only shows the question is not an offer of the first decision', () => {
      const { view, root } = shownOnly();
      expect(offersMissing(root, view)).toEqual(['3 first']);
    });

    it.each(['hidden', 'inert'])('an answer button that is %s does not count', (how) => {
      const { view, root, card } = shownOnly();
      const box = answerIn(card);
      expect(offersMissing(root, view)).toEqual([]);
      box.setAttribute(how, '');
      expect(offersMissing(root, view)).toEqual(['3 first']);
    });

    it('the link to its page counts in the panel, for this decision and in sight only', () => {
      const { view, root, card } = shownOnly();
      const link = document.createElement('a');
      link.href = `#/item/${view.first!.id}`;
      root.append(link);
      expect(offersMissing(root, view)).toEqual(['3 first']);
      card.append(link);
      expect(offersMissing(root, view)).toEqual([]);
      link.href = '#/item/g0-1';
      expect(offersMissing(root, view)).toEqual(['3 first']);
      link.href = `#/item/${view.first!.id}`;
      link.hidden = true;
      expect(offersMissing(root, view)).toEqual(['3 first']);
    });

    it('the words "Nothing waiting" on a quiet day', () => {
      const [empty] = madeUpDays();
      const root = mountedHome(empty!.state, ctxOf()).node;
      takeOut('.plain-clear')(root);
      expect(offersMissing(root, viewOf(empty!.state))).toEqual(['2 count']);
    });
  });

  it("holds line 5, the lead's conversation, as not offered by the site", () => {
    expect(LINE_5).toEqual({ line: '5 lead conversation', held: 'not offered by the site' });
    const root = document.createElement('div');
    for (const day of madeUpDays()) {
      useDay(day);
      expect(offersMissing(root, viewOf(day.state)).filter((l) => l.startsWith('5'))).toEqual([]);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------- start.js

describe('the home start.js hands over', () => {
  const quay = { id: 'quay', name: 'Quay', bar: { light: '#F0E8DD', dark: '#1C140A' } };
  const added: [EventTarget, string, any][] = [];

  beforeEach(() => {
    vi.resetModules();
    const real = document.addEventListener.bind(document);
    vi.spyOn(document, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      added.push([document, type, fn]);
      real(type, fn, o);
    }) as never);
  });
  afterEach(() => {
    for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
    for (const path of [DRESS_JS, THEMES_JS, FILES_JS, LOCK_JS, ROUTER_JS]) vi.doUnmock(path);
    vi.restoreAllMocks();
    vi.resetModules();
  });

  /** Starts the page as dressed in `quay`, with `files` as THEME_FILES, and gives the home screen and mountedHome. */
  const started = async (files: Record<string, () => Promise<unknown>>) => {
    const load = vi.fn(async (..._args: any[]) => ({ redraw: () => {}, refresh: async () => {}, state: () => null }));
    vi.doMock(DRESS_JS, () => ({
      SHEET_WAIT_MS: 4000,
      worn: () => 'quay',
      change: async () => false,
      dress: () => ({ theme: quay, ready: Promise.resolve('theme') }),
    }));
    vi.doMock(THEMES_JS, async (original) => ({
      ...(await original<object>()),
      THEMES: Object.freeze([quay]),
      CHOICES: Object.freeze(['quay', 'today']),
    }));
    vi.doMock(FILES_JS, () => ({ THEME_FILES: Object.freeze(files) }));
    vi.doMock(LOCK_JS, async (original) => ({ ...(await original<object>()), openLock: async () => {} }));
    vi.doMock(ROUTER_JS, async (original) => ({ ...(await original<object>()), load }));
    await import(/* @vite-ignore */ START_JS);
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    const plain = (await import(/* @vite-ignore */ HOME_JS)).mountedHome;
    return { home: (load.mock.calls[0]![3] as any).screens.home, plain };
  };

  it('is themedHome for a theme that THEME_FILES knows, which asks for its module', async () => {
    const theme = madeUpTheme();
    const files = { quay: vi.fn(async () => theme.module) };
    const { home, plain } = await started(files);
    expect(home).not.toBe(plain);
    const mounted = home(stateOf(), ctxOf());
    document.body.replaceChildren(mounted.node);
    await settle();
    expect(files.quay).toHaveBeenCalledTimes(1);
    expect(standsThemed(mounted.node)).toBe(true);
    mounted.leave();
  });

  it('is mountedHome for any other theme', async () => {
    const { home, plain } = await started({});
    expect(home).toBe(plain);
  });
});

describe('start.js as the looks change', () => {
  const quay = { id: 'quay', name: 'Quay', bar: { light: '#F0E8DD', dark: '#1C140A' } };
  const reef = { id: 'reef', name: 'Reef', bar: { light: '#DDE8F0', dark: '#0A141C' } };
  const added: [EventTarget, string, any][] = [];
  /** What the made-up dress.js wears, and what it was told to call when a sheet answers. */
  let wornId: string | null;
  let sheetMoved: () => void;
  const worn = vi.fn(() => wornId);

  const go = async (hash: string) => {
    if (location.hash === hash) return;
    const changed = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
    location.hash = hash;
    await changed;
    await settle();
  };
  const pick = async (id: string) => {
    await go('#/settings');
    document.querySelector<HTMLButtonElement>(`[data-look-choice="${id}"]`)!.click();
    await settle();
    await go('#/');
  };
  const app = () => document.getElementById('app')!;

  beforeEach(async () => {
    vi.resetModules();
    location.hash = '';
    for (const target of [window, document] as EventTarget[]) {
      const real = target.addEventListener.bind(target);
      vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
        if (fn !== null) added.push([target, type, fn]);
        real(type, fn, o);
      }) as never);
    }
    vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
    const main = document.createElement('main');
    main.id = 'app';
    document.body.replaceChildren(main);
    worn.mockClear();
  });
  afterEach(() => {
    for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
    for (const path of [DRESS_JS, THEMES_JS, FILES_JS, LOCK_JS, ROUTER_JS]) vi.doUnmock(path);
    localStorage.clear();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  /** Starts the page on the real router, dressed in `theme` (null for the plain look), with no slot. The lock and the visit may be held back. */
  const started = async (
    files: Record<string, () => Promise<unknown>>,
    theme: typeof quay | null = quay,
    held: { lock?: Promise<unknown>; visit?: Promise<unknown> } = {},
  ) => {
    const state = stateOf();
    const fetcher = async (url: string) => {
      if (url === '/api/visit') await held.visit;
      return { ok: true, status: 200, json: async () => (url === '/api/state' ? state : {}) };
    };
    wornId = theme?.id ?? null;
    vi.doMock(DRESS_JS, () => ({
      SHEET_WAIT_MS: 4000,
      worn,
      change: async (id: string) => ((wornId = id), true),
      dress: (o: { moved: () => void }) => {
        sheetMoved = o.moved;
        return { theme, ready: Promise.resolve(theme === null ? 'plain' : 'theme') };
      },
    }));
    vi.doMock(THEMES_JS, async (original) => ({
      ...(await original<object>()),
      THEMES: Object.freeze([quay, reef]),
      CHOICES: Object.freeze(['quay', 'reef', 'today']),
    }));
    vi.doMock(FILES_JS, () => ({ THEME_FILES: Object.freeze(files) }));
    vi.doMock(LOCK_JS, async (original) => ({ ...(await original<object>()), openLock: async () => void (await held.lock) }));
    vi.doMock(ROUTER_JS, async (original) => {
      const router = await original<any>();
      return { ...router, load: (_f: unknown, _r: unknown, _s: unknown, look: unknown) => router.load(fetcher, () => {}, [], look) };
    });
    await import(/* @vite-ignore */ START_JS);
    await settle();
  };
  const both = (over: MadeOver = {}) => {
    const one = madeUpTheme(over);
    const two = madeUpTheme();
    return {
      one,
      two,
      files: { quay: vi.fn(async () => one.module), reef: vi.fn(async () => two.module) },
    };
  };

  it('asks what dress() gave, never worn(), for the first home', async () => {
    const { files } = both();
    await started(files);
    expect(standsThemed(app())).toBe(true);
    expect(worn).not.toHaveBeenCalled();
  });

  it("has the picked theme's home after a pick, with the first left, and asks for each module once", async () => {
    const { one, two, files } = both();
    await started(files);
    await pick('reef');
    expect(standsThemed(app())).toBe(true);
    expect(one.made.leaves).toBe(1);
    expect(one.made.homes).toBe(1);
    expect(two.made.homes).toBe(1);
    await pick('quay');
    expect(standsThemed(app())).toBe(true);
    expect(one.made.homes).toBe(2);
    expect(two.made.leaves).toBe(1);
    expect(files.quay).toHaveBeenCalledTimes(1);
    expect(files.reef).toHaveBeenCalledTimes(1);
  });

  it('says so on the plain home when the first sheet of a theme failed, until a look is picked', async () => {
    const { one, files } = both();
    await started({ quay: files.quay });
    expect(standsThemed(app())).toBe(true);
    wornId = null;
    sheetMoved();
    await settle();
    failed(app(), 'Quay');
    expect(one.made.leaves).toBe(1);
    await pick('reef');
    expect(standsPlain(app())).toBe(true);
    expect(app().textContent).not.toContain('could not be drawn');
  });

  it("plugs today's motion when the first sheet of a theme failed", async () => {
    const own = vi.fn();
    const { files } = both({ move: { move: own } });
    await started(files);
    const motion = await import(/* @vite-ignore */ MOTION_JS);
    const todays = vi.spyOn(motion.realMotion, 'move').mockImplementation(() => {});
    wornId = null;
    sheetMoved();
    await settle();
    motion.move('forward', document.createElement('article'));
    expect(own).not.toHaveBeenCalled();
    expect(todays).toHaveBeenCalledTimes(1);
  });

  it('never draws a theme whose first sheet failed under the lock', async () => {
    const own = vi.fn();
    const { one, files } = both({ move: { move: own } });
    const lock = later();
    const visit = later();
    await started(files, quay, { lock: lock.promise, visit: visit.promise });
    wornId = null;
    sheetMoved();
    lock.give(null);
    await settle();
    // The load has not answered yet: its visit is still out.
    failed(app(), 'Quay');
    const motion = await import(/* @vite-ignore */ MOTION_JS);
    const todays = vi.spyOn(motion.realMotion, 'move').mockImplementation(() => {});
    motion.move('forward', document.createElement('article'));
    expect(own).not.toHaveBeenCalled();
    expect(todays).toHaveBeenCalledTimes(1);
    visit.give(null);
    await settle();
    failed(app(), 'Quay');
    expect(one.made.homes).toBe(0);
    expect(files.quay).not.toHaveBeenCalled();
  });

  it("has today's motion at once when the first sheet fails during the load, and the plain home after it", async () => {
    const own = vi.fn();
    const { one, files } = both({ move: { move: own } });
    const visit = later();
    await started(files, quay, { visit: visit.promise });
    expect(standsThemed(app())).toBe(true);
    const motion = await import(/* @vite-ignore */ MOTION_JS);
    const todays = vi.spyOn(motion.realMotion, 'move').mockImplementation(() => {});
    wornId = null;
    sheetMoved();
    motion.move('forward', document.createElement('article'));
    expect(own).not.toHaveBeenCalled();
    expect(todays).toHaveBeenCalledTimes(1);
    visit.give(null);
    await settle();
    failed(app(), 'Quay');
    expect(one.made.leaves).toBe(1);
  });

  it('says nothing on the plain home when the plain look is worn because no theme is there', async () => {
    await started({}, null);
    expect(standsPlain(app())).toBe(true);
    expect(app().textContent).not.toContain('could not be drawn');
  });

  it.each(['reef', 'today'])("plugs today's motion when %s, a look without a move, is picked", async (next) => {
    const own = vi.fn();
    const { files } = both({ move: { move: own } });
    await started(files);
    const motion = await import(/* @vite-ignore */ MOTION_JS);
    const todays = vi.spyOn(motion.realMotion, 'move').mockImplementation(() => {});
    motion.move('forward', document.createElement('article'));
    expect(own).toHaveBeenCalledTimes(1);
    await pick(next);
    motion.move('forward', document.createElement('article'));
    expect(own).toHaveBeenCalledTimes(1);
    expect(todays).toHaveBeenCalledTimes(1);
  });
});
