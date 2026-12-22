// @vitest-environment happy-dom
import { h } from '../public/app/h.js';
import { exampleDisplay } from '../../format/example-display.ts';
import { statusLine } from '../public/app/model.js';
import { renderHome } from '../public/app/view-home.js';
import { renderSettings, SETTINGS, SECTION_ANSWERING, SECTION_ABOUT, FACE_ID_FALLBACK } from '../public/app/view-settings.js';
import { load, route, slotRoute } from '../public/app/router.js';

const NOW = new Date('2026-12-02T12:00:00Z');
const state = (over: Record<string, unknown> = {}) => ({
  me: { label: 'Me', owner: true },
  chat: false,
  display: { ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-02T11:30:00Z' } },
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
  ...over,
});
const offered = () => state({ answering: { offOffered: true, mode: 'on' } });
const row = (setting: string, text: string) => h('div', { class: 'role-row', 'data-setting': setting }, h('span', { class: 'row-label' }, text));
const text = (n: Element) => n.textContent ?? '';
const titles = (root: Element) => [...root.querySelectorAll('.section-title')].map(text);
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const fetcherOf = (body: unknown) => async (url: string) => ok(url === '/api/state' ? body : {});
const app = () => document.getElementById('app')!;

beforeEach(() => {
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});

describe('the Settings route', () => {
  it('route reads #/settings and #/settings/ as settings, and sends #/settings/x home', () => {
    expect(route('#/settings')).toEqual({ screen: 'settings', arg: null });
    expect(route('#/settings/')).toEqual({ screen: 'settings', arg: null });
    expect(route('#/settings/x').screen).toBe('home');
    expect(slotRoute('#/settings')).toBeNull();
  });
});

describe('renderSettings', () => {
  it('draws its head, its rows by data-setting, and About', () => {
    const s = state();
    const root = renderSettings(s as any, [row('key', 'K'), row('other', 'O'), row('face-id', 'F')], NOW);
    expect(root.getAttribute('data-screen')).toBe('settings');
    const back = root.querySelector('header.list-head a.back')!;
    expect(back.getAttribute('href')).toBe('#/');
    expect(text(back)).toBe('Home');
    expect(text(root.querySelector('h1.list-title')!)).toBe(SETTINGS);
    expect(SETTINGS).toBe('Settings');
    expect(titles(root)).toEqual([SECTION_ANSWERING, SECTION_ABOUT]);
    expect([SECTION_ANSWERING, SECTION_ABOUT]).toEqual(['Answering', 'About']);
    const sections = [...root.querySelectorAll('h2.section-title')];
    const answering = sections[0]!.nextElementSibling!;
    expect(answering.classList.contains('card')).toBe(true);
    expect(answering.classList.contains('rows')).toBe(true);
    expect([...answering.querySelectorAll('.role-row')].map((r) => r.getAttribute('data-setting'))).toEqual(['face-id', 'key', 'other']);
    const about = sections[1]!.nextElementSibling!;
    const rows = about.querySelectorAll('.role-row');
    expect(rows.length).toBe(1);
    const line = statusLine(s as any, NOW)!;
    expect(text(rows[0]!)).toBe(line.text);
    expect(rows[0]!.classList.contains('stale')).toBe(line.stale);
  });

  it('marks the About row stale exactly when the status line is', () => {
    const old = state({ receivedAt: '2026-12-02T01:00:00Z', display: { ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-02T01:00:00Z' } } });
    const line = statusLine(old as any, NOW)!;
    expect(line.stale).toBe(true);
    const root = renderSettings(old as any, [], NOW);
    expect(root.querySelectorAll('.build-row').length).toBe(1);
    expect(root.querySelector('.build-row')!.classList.contains('stale')).toBe(true);
    expect(text(root.querySelector('.build-row')!)).toBe(line.text);
  });

  it('with no rows there is no Answering section, and with no display no About', () => {
    const root = renderSettings(state({ display: null }) as any, [], NOW);
    expect(root.querySelectorAll('.section-title').length).toBe(0);
  });

  it('the fallback row is drawn when switching is offered and no face-id row came', () => {
    const withKey = renderSettings(offered() as any, [row('key', 'K')], NOW);
    const first = withKey.querySelector('h2.section-title + .card .role-row')!;
    // the fallback, the key row, and the About row
    expect(withKey.querySelectorAll('.role-row').length).toBe(3);
    expect(first.tagName).toBe('A');
    expect(first.getAttribute('href')).toBe('#/switch');
    expect(text(first.querySelector('.row-label')!)).toBe(FACE_ID_FALLBACK);
    expect(FACE_ID_FALLBACK).toBe('Face ID check');
    expect(withKey.querySelectorAll('a.role-row[href="#/switch"]').length).toBe(1);

    const withFace = renderSettings(offered() as any, [row('face-id', 'F')], NOW);
    expect(withFace.querySelectorAll('a.role-row[href="#/switch"]').length).toBe(0);

    const notOffered = renderSettings(state() as any, [row('key', 'K')], NOW);
    expect(notOffered.querySelectorAll('a.role-row[href="#/switch"]').length).toBe(0);
  });

  it('draws the fallback alone when switching is offered and no row came', () => {
    const root = renderSettings(offered() as any, [], NOW);
    expect(titles(root)).toEqual(['Answering', 'About']);
    expect(root.querySelectorAll('a.role-row[href="#/switch"]').length).toBe(1);
  });
});

describe('the router and the slot parts', () => {
  it('collects settings rows, leaving out a part that throws, returns null, a string or an object', async () => {
    location.hash = '#/settings';
    const node = row('key', 'Mine');
    const slots = [
      { settings: () => node },
      { settings: () => { throw new Error('no'); } },
      { settings: () => null },
      { settings: () => 'text' },
      { settings: () => ({}) },
      {},
    ];
    await load(fetcherOf(state()), () => {}, slots as any);
    expect(app().textContent).not.toBe('');
    const drawn = app().querySelectorAll('[data-setting]');
    expect(drawn.length).toBe(1);
    expect(drawn[0]).toBe(node);
    // exactly the one node: nothing else, such as the string's text, sits in the Answering card
    const card = app().querySelector('h2.section-title + .card.rows')!;
    expect(card.childNodes.length).toBe(1);
    expect(card.textContent).toBe('Mine');
  });

  it('collects homeEntry nodes on Home only, in slot order, after Tokens', async () => {
    let calls = 0;
    const one = h('a', { class: 'card entry', href: '#/one' }, 'One');
    const two = h('a', { class: 'card entry', href: '#/two' }, 'Two');
    const slots = [{ homeEntry: () => (calls++, one) }, {}, { homeEntry: () => (calls++, two) }, {}, {}, {}];
    await load(fetcherOf(state()), () => {}, slots as any);
    const entries = [...app().querySelectorAll('.entries > *')];
    const at = (n: Element) => entries.indexOf(n);
    expect(at(one)).toBeGreaterThan(-1);
    expect(at(two)).toBe(at(one) + 1);
    expect(entries[at(one) - 1]!.getAttribute('href')).toBe('#/tokens');
    expect(calls).toBe(2);

    calls = 0;
    location.hash = '#/list';
    await load(fetcherOf(state()), () => {}, slots as any);
    expect(calls).toBe(0);
    location.hash = '#/switch';
    await load(fetcherOf(state()), () => {}, slots as any);
    expect(calls).toBe(0);
  });
});

describe('Home ends with the Settings entry', () => {
  it('renderHome(state, now) has the Settings group as its last child', () => {
    const root = renderHome(state() as any, NOW);
    const last = root.lastElementChild!;
    expect(last.tagName).toBe('DIV');
    expect(last.classList.contains('card')).toBe(true);
    expect(last.classList.contains('rows')).toBe(true);
    const links = last.querySelectorAll('a.role-row.settings-entry');
    expect(links.length).toBe(1);
    expect(last.children.length).toBe(1);
    expect(links[0]!.getAttribute('href')).toBe('#/settings');
    expect(text(links[0]!.querySelector('.row-label')!)).toBe('Settings');
    const chev = links[0]!.querySelector('.row-chev')!;
    expect(chev.getAttribute('aria-hidden')).toBe('true');
    expect(text(chev)).toBe('›');
  });

  it('with no display, Home still holds Nothing here yet and the Settings entry', () => {
    const root = renderHome(state({ display: null }) as any, NOW);
    expect(root.getAttribute('data-screen')).toBe('home');
    expect(text(root)).toContain('Nothing here yet.');
    expect(root.querySelectorAll('a.settings-entry').length).toBe(1);
    const last = root.lastElementChild!;
    expect(last.matches('div.card.rows')).toBe(true);
    expect(last.querySelector('a.settings-entry')).not.toBeNull();
  });
});
