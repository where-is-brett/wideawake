// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { h } from '../public/app/h.js';
import { exampleDisplay } from '../../format/example-display.ts';
import { resetChatState } from '../public/app/view-chat.js';
import { makeActions } from '../public/app/write.js';
import { load, slotRoute, SLOT_SCREENS } from '../public/app/router.js';

// The six real slot modules, as objects a test may fill and empty again. Every other test passes its own slots.
const wired = vi.hoisted(() => ({ register: {}, card: {}, session: {}, hold: {}, answers: {}, switch: {} }) as Record<string, any>);
vi.mock('../public/app/slots/register.js', () => ({ slot: wired.register }));
vi.mock('../public/app/slots/card.js', () => ({ slot: wired.card }));
vi.mock('../public/app/slots/session.js', () => ({ slot: wired.session }));
vi.mock('../public/app/slots/hold.js', () => ({ slot: wired.hold }));
vi.mock('../public/app/slots/answers.js', () => ({ slot: wired.answers }));
vi.mock('../public/app/slots/switch.js', () => ({ slot: wired.switch }));

const SLOTS = ['register', 'card', 'session', 'hold', 'answers', 'switch'];
const CANT = "Can't reach the dashboard right now.";
const st = {
  me: { label: 'Me', owner: true },
  chat: true,
  display: exampleDisplay,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [],
  previousVisit: null,
  chats: {},
};
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const good = async (url: string) => ok(url === '/api/state' ? st : {});
const down = async () => ({ ok: false, status: 500, json: async () => ({}) });
const app = () => document.getElementById('app')!;
const read = (path: string) => readFileSync(process.cwd() + '/site/public/' + path, 'utf8');
const six = (over: Record<number, object>) => SLOTS.map((_, i) => over[i] ?? {});
const REGISTER = 0;
const CARD = 1;

beforeEach(() => {
  resetChatState();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});

describe('an unfilled page slot shows nothing', () => {
  it.each(['#/register', '#/confirm/q-1/proposed', '#/answers', '#/switch'])('%s draws only "Nothing here."', async (hash) => {
    location.hash = hash;
    await load(good);
    expect(app().textContent).toBe('HomeNothing here.');
    expect(app().children.length).toBe(1);
    expect(app().querySelectorAll('*').length).toBe(3);
    expect(app().firstElementChild!.tagName).toBe('SECTION');
    expect(app().firstElementChild!.getAttribute('data-screen')).toBe('nothing');
  });
  it('draws the home screen as before, with nothing put before it', async () => {
    await load(good);
    expect(app().textContent).not.toContain('Nothing here.');
    expect(app().textContent).not.toContain(CANT);
    expect(app().firstElementChild!.getAttribute('data-screen')).not.toBe('nothing');
    expect(app().querySelector('[data-screen="nothing"]')).toBeNull();
  });
  it('draws a hash that does not decode as the home screen', async () => {
    location.hash = '#/confirm/%E0%A4%A';
    await load(good);
    expect(app().textContent).not.toContain('Nothing here.');
  });
});

describe('slotRoute names the four slot screens and nothing else', () => {
  it('gives the slot, the screen and the decoded rest', () => {
    expect(slotRoute('#/register')).toEqual({ slot: 'register', screen: 'register', arg: [] });
    expect(slotRoute('#/confirm/q-1/option-2')).toEqual({ slot: 'card', screen: 'confirm', arg: ['q-1', 'option-2'] });
    expect(slotRoute('#/answers')).toEqual({ slot: 'answers', screen: 'answers', arg: [] });
    expect(slotRoute('#/switch')).toEqual({ slot: 'switch', screen: 'switch', arg: [] });
    expect(slotRoute('#/confirm/q%2F1/a%20b')).toEqual({ slot: 'card', screen: 'confirm', arg: ['q/1', 'a b'] });
    expect(slotRoute('#/confirm//q-1/')).toEqual({ slot: 'card', screen: 'confirm', arg: ['q-1'] });
  });
  it('splits a hash as route does: the slash after the hash is optional, empty parts are dropped', () => {
    expect(slotRoute('#register')).toEqual({ slot: 'register', screen: 'register', arg: [] });
    expect(slotRoute('#//register')).toEqual({ slot: 'register', screen: 'register', arg: [] });
    expect(slotRoute('#confirm/q-1')).toEqual({ slot: 'card', screen: 'confirm', arg: ['q-1'] });
  });
  it.each(['', '#/', '#/nonsense', '#/item/q-1', '#/run', '#/chat/q-1', '#/confirm/%E0%A4%A', '#/answers/%E0%A4%A', '#/Register'])(
    'gives null for %j',
    (hash) => {
      expect(slotRoute(hash)).toBeNull();
    },
  );
  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'])('gives null for the inherited name %s', (name) => {
    expect(slotRoute('#/' + name)).toBeNull();
    expect(slotRoute('#/' + name + '/x')).toBeNull();
  });
  it('holds exactly the four first parts, frozen', () => {
    expect({ ...SLOT_SCREENS }).toEqual({ register: 'register', confirm: 'card', answers: 'answers', switch: 'switch', undo: 'undo' });
    expect(Object.isFrozen(SLOT_SCREENS)).toBe(true);
  });
});

describe('a filled page slot is read', () => {
  it('calls the screen with the state, the rest of the hash and the actions, and draws its node', async () => {
    const seen: unknown[][] = [];
    location.hash = '#/confirm/q-1/a%20b';
    await load(good, undefined, six({
      [CARD]: { screens: { confirm: (...a: unknown[]) => (seen.push(a), h('p', { 'data-made': 'up' }, 'made up')) } },
    }));
    expect(seen.length).toBeGreaterThan(0);
    const [state, arg, actions] = seen[0] as [any, string[], any];
    expect(state.me).toEqual(st.me);
    expect(arg).toEqual(['q-1', 'a b']);
    expect(Object.keys(actions).sort()).toEqual(Object.keys(makeActions(good as any, async () => {})).sort());
    expect(Object.keys(actions).length).toBeGreaterThan(0);
    expect(app().querySelector('[data-made="up"]')!.textContent).toBe('made up');
    expect(app().textContent).not.toContain('Nothing here.');
  });
  it('calls the screen with an empty rest for a hash that has none', async () => {
    let got: unknown = null;
    location.hash = '#/register';
    await load(good, undefined, six({ [REGISTER]: { screens: { register: (_s: unknown, arg: unknown) => ((got = arg), h('p', null, 'r')) } } }));
    expect(got).toEqual([]);
    expect(app().textContent).toBe('r');
  });
  it('reads a screen only from the slot that owns the first part', async () => {
    location.hash = '#/register';
    await load(good, undefined, six({ [CARD]: { screens: { register: () => h('p', null, 'wrong slot') } } }));
    expect(app().textContent).toBe('HomeNothing here.');
    location.hash = '#/confirm/q-1';
    await load(good, undefined, six({ [REGISTER]: { screens: { confirm: () => h('p', null, 'wrong slot') } } }));
    expect(app().textContent).toBe('HomeNothing here.');
  });
  it('shows "Nothing here." when the owning slot has no screen of that name', async () => {
    location.hash = '#/answers';
    await load(good, undefined, six({ 4: { screens: { other: () => h('p', null, 'other') } }, 1: { screens: { answers: () => h('p', null, 'x') } } }));
    expect(app().textContent).toBe('HomeNothing here.');
  });
  it('shows "Nothing here." when the screen registered under the name is not a function', async () => {
    location.hash = '#/register';
    await load(good, undefined, six({ [REGISTER]: { screens: { register: 'x' } } }));
    expect(app().textContent).toBe('HomeNothing here.');
    expect(app().textContent).not.toContain(CANT);
  });
  it('does not call a slot screen for a Part A screen', async () => {
    let called = 0;
    location.hash = '#/list';
    await load(good, undefined, six({ [REGISTER]: { screens: { register: () => (called++, h('p', null, 'r')), list: () => (called++, h('p', null, 'l')) } } }));
    expect(called).toBe(0);
  });
  it('draws a header before the screen, on every screen, in slot order', async () => {
    const slots = six({
      2: { header: () => h('p', { 'data-hdr': 'two' }, 'two') },
      0: { header: () => h('p', { 'data-hdr': 'zero' }, 'zero') },
      3: { header: () => null },
    });
    for (const hash of ['#/', '#/list', '#/register']) {
      location.hash = hash;
      await load(good, undefined, slots);
      const kids = [...app().children];
      expect(kids[0].getAttribute('data-hdr')).toBe('zero');
      expect(kids[1].getAttribute('data-hdr')).toBe('two');
      expect(kids.length).toBeGreaterThanOrEqual(3);
      expect(kids[2].hasAttribute('data-hdr')).toBe(false);
    }
  });
  it('gives a header the state', async () => {
    let got: any = null;
    await load(good, undefined, six({ 0: { header: (s: unknown) => ((got = s), null) } }));
    expect(got).not.toBeNull();
    expect(got.me).toEqual(st.me);
  });
  it('calls beforeDraw with the state before anything is drawn, in slot order', async () => {
    const order: string[] = [];
    location.hash = '#/register';
    await load(good, undefined, six({
      0: {
        beforeDraw: (s: any) => order.push('before0:' + typeof s?.me),
        header: () => (order.push('header'), null),
        screens: { register: () => (order.push('screen'), h('p', null, 'r')) },
      },
      4: { beforeDraw: (s: any) => order.push('before4:' + typeof s?.me) },
    }));
    expect(order).toEqual(['before0:object', 'before4:object', 'screen', 'header']);
  });
  it('calls beforeDraw with null when the state cannot be fetched', async () => {
    const got: unknown[] = [];
    await load(down, undefined, six({ 0: { beforeDraw: (s: unknown) => got.push(s) } }));
    expect(got).toEqual([null]);
    expect(app().textContent).toContain(CANT);
  });
  it('is not stopped by a beforeDraw that throws, and the later ones still run', async () => {
    const got: string[] = [];
    location.hash = '#/register';
    await load(good, undefined, six({
      0: { beforeDraw: () => { throw new Error('boom'); }, screens: { register: () => h('p', null, 'drawn') } },
      1: { beforeDraw: () => got.push('after') },
    }));
    expect(app().textContent).toBe('drawn');
    expect(got.length).toBeGreaterThan(0);
  });
  it('leaves out a header that throws while the screen and the other headers draw', async () => {
    location.hash = '#/register';
    await load(good, undefined, six({
      0: { header: () => { throw new Error('boom'); }, screens: { register: () => h('p', null, 'screen') } },
      1: { header: () => h('p', null, 'one') },
      2: { header: () => h('p', null, 'two') },
    }));
    expect([...app().childNodes].map((c) => c.textContent)).toEqual(['one', 'two', 'screen']);
  });
  it('leaves out a header that gives something that is not a node', async () => {
    location.hash = '#/register';
    await load(good, undefined, six({
      0: { header: () => 'text' as any, screens: { register: () => h('p', null, 'screen') } },
      1: { header: () => h('p', null, 'one') },
    }));
    expect([...app().childNodes].map((c) => c.textContent)).toEqual(['one', 'screen']);
  });
  it('shows the error card when a screen throws, with no header drawn', async () => {
    location.hash = '#/register';
    await load(good, undefined, six({
      0: { screens: { register: () => { throw new Error('boom'); } } },
      1: { header: () => h('p', null, 'one') },
    }));
    expect(app().textContent).toContain(CANT);
    expect(app().querySelector('button')!.textContent).toBe('Retry');
    expect(app().textContent).not.toContain('one');
  });
  it('shows the error card when a screen gives something that is not a node', async () => {
    location.hash = '#/register';
    await load(good, undefined, six({ 0: { screens: { register: () => 'text' as any } } }));
    expect(app().textContent).toContain(CANT);
  });
});

describe('an error line is drawn by the error card\'s Retry', () => {
  it('draws each slot\'s line after Retry, in slot order, leaving out one that throws or is no node', async () => {
    await load(down, undefined, six({
      4: { errorLine: () => h('p', { 'data-line': 'four' }, 'four') },
      0: { errorLine: () => h('p', { 'data-line': 'zero' }, 'zero') },
      1: { errorLine: () => { throw new Error('boom'); } },
      2: { errorLine: () => null },
      3: { errorLine: () => 'text' as any },
    }));
    const card = app().querySelector('section[role="alert"]')!;
    const kids = [...card.childNodes].map((c) => (c as Element).tagName + ':' + c.textContent);
    expect(kids).toEqual(['P:' + CANT, 'BUTTON:Retry', 'P:zero', 'P:four']);
  });
  it('is exactly Part A\'s card with the real empty slots', async () => {
    await load(down);
    const card = app().querySelector('section[role="alert"]')!;
    expect(app().children.length).toBe(1);
    expect([...card.childNodes].map((c) => (c as Element).tagName + ':' + c.textContent)).toEqual(['P:' + CANT, 'BUTTON:Retry']);
  });
  it('is also drawn when a screen throws', async () => {
    location.hash = '#/register';
    await load(good, undefined, six({
      0: { screens: { register: () => { throw new Error('boom'); } }, errorLine: () => h('p', null, 'line') },
    }));
    const card = app().querySelector('section[role="alert"]');
    expect(card).not.toBeNull();
    expect(card!.lastElementChild!.textContent).toBe('line');
  });
});

describe('the router reads the six real slot modules, each in its own place', () => {
  afterEach(() => {
    for (const name of SLOTS) for (const key of Object.keys(wired[name])) delete wired[name][key];
  });
  it('draws a screen the card slot registers for #/confirm, with no slots passed', async () => {
    wired.card.screens = { confirm: (_s: unknown, arg: string[]) => h('p', null, 'card ' + arg.join(',')) };
    location.hash = '#/confirm/q-1';
    await load(good);
    expect(app().textContent).toBe('card q-1');
  });
  it.each(Object.entries(SLOT_SCREENS))('reads the screen %s from the %s slot module, and from no other', async (screen, slot) => {
    for (const name of SLOTS) {
      wired[name].screens = { [screen]: () => h('p', null, 'from ' + name) };
      location.hash = '#/' + screen;
      await load(good);
      expect(app().textContent).toBe(name === slot ? 'from ' + name : 'HomeNothing here.');
      delete wired[name].screens;
    }
  });
  it('draws every real slot\'s beforeDraw, header and error line, in slot order, with no slots passed', async () => {
    const order: string[] = [];
    for (const name of SLOTS) {
      wired[name].beforeDraw = () => order.push('b:' + name);
      wired[name].header = () => h('p', null, 'h:' + name);
      wired[name].errorLine = () => h('p', null, 'e:' + name);
    }
    await load(good);
    expect(order.slice(0, 6)).toEqual(SLOTS.map((n) => 'b:' + n));
    expect([...app().children].slice(0, 6).map((c) => c.textContent)).toEqual(SLOTS.map((n) => 'h:' + n));
    await load(down);
    const card = app().querySelector('section[role="alert"]')!;
    expect([...card.children].slice(2).map((c) => c.textContent)).toEqual(SLOTS.map((n) => 'e:' + n));
  });
});

const EMPTY_SLOTS = SLOTS.filter((n) => n !== 'card' && n !== 'hold' && n !== 'answers' && n !== 'switch'); // filled by piece 7, hold by piece 8b, answers by piece 9
const EMPTY_JS = EMPTY_SLOTS.filter((n) => n !== 'session'); // filled by piece 8a
describe('the slots are registration points only', () => {
  it.each(EMPTY_JS.filter((n) => n !== 'register'))('%s.js is exactly the empty registration', (name) => { // register.js is filled by piece 5
    expect(read('app/slots/' + name + '.js')).toBe(
      "// @ts-check\n/** @type {import('./types.js').PageSlot} */\nexport const slot = {};\n",
    );
  });
  it.each(EMPTY_SLOTS)('%s.css is empty', (name) => {
    expect(read('app/slots/' + name + '.css')).toBe('');
  });
  it('card.js registers exactly the confirm screen, beforeDraw and settings', async () => {
    const { slot } = await vi.importActual<any>('../public/app/slots/card.js');
    expect(Object.keys(slot).sort()).toEqual(['beforeDraw', 'screens', 'settings']);
    expect(Object.keys(slot.screens)).toEqual(['confirm']);
    expect([typeof slot.screens.confirm, slot.screens.confirm.length]).toEqual(['function', 3]);
    expect([typeof slot.beforeDraw, slot.beforeDraw.length]).toEqual(['function', 1]);
    expect([typeof slot.settings, slot.settings.length]).toEqual(['function', 1]);
  });
  it('card.css loads nothing from elsewhere', () => {
    expect(read('app/slots/card.css')).not.toMatch(/@import|url\(/i);
  });
  it('session.js registers exactly beforeDraw, header and errorLine', async () => {
    const { slot } = await vi.importActual<any>('../public/app/slots/session.js');
    expect(Object.keys(slot).sort()).toEqual(['beforeDraw', 'errorLine', 'header']);
    expect([typeof slot.beforeDraw, slot.beforeDraw.length, typeof slot.header, slot.header.length, typeof slot.errorLine, slot.errorLine.length]).toEqual(['function', 1, 'function', 1, 'function', 0]);
    expect(Object.isFrozen(slot)).toBe(true);
  });
  it('hold.js registers exactly beforeDraw and header', async () => {
    const { slot } = await vi.importActual<any>('../public/app/slots/hold.js');
    expect(Object.keys(slot).sort()).toEqual(['beforeDraw', 'header']);
    expect([typeof slot.beforeDraw, slot.beforeDraw.length]).toEqual(['function', 1]);
    expect([typeof slot.header, slot.header.length]).toEqual(['function', 1]);
  });
  it('hold.css loads nothing from elsewhere', () => {
    expect(read('app/slots/hold.css')).not.toMatch(/@import|url\(/i);
  });
  it('answers.js registers exactly the answers screen, beforeDraw and homeEntry', async () => {
    const { slot } = await vi.importActual<any>('../public/app/slots/answers.js');
    expect(Object.keys(slot).sort()).toEqual(['beforeDraw', 'homeEntry', 'screens']);
    expect(Object.keys(slot.screens)).toEqual(['answers']);
    expect([typeof slot.screens.answers, slot.screens.answers.length]).toEqual(['function', 3]);
    expect([typeof slot.beforeDraw, slot.beforeDraw.length]).toEqual(['function', 1]);
    expect([typeof slot.homeEntry, slot.homeEntry.length]).toEqual(['function', 1]);
  });
  it('answers.css loads nothing from elsewhere', () => {
    expect(read('app/slots/answers.css')).not.toMatch(/@import|url\(/i);
  });
  it('switch.js registers exactly the switch screen, header, settings and beforeDraw', async () => {
    const { slot } = await vi.importActual<any>('../public/app/slots/switch.js');
    expect(Object.keys(slot).sort()).toEqual(['beforeDraw', 'header', 'screens', 'settings']);
    expect(Object.keys(slot.screens)).toEqual(['switch']);
    expect([typeof slot.screens.switch, slot.screens.switch.length]).toEqual(['function', 3]);
    expect([typeof slot.header, slot.header.length]).toEqual(['function', 1]);
    expect([typeof slot.settings, slot.settings.length]).toEqual(['function', 1]);
    expect([typeof slot.beforeDraw, slot.beforeDraw.length]).toEqual(['function', 1]);
  });
  it('switch.css loads nothing from elsewhere', () => {
    expect(read('app/slots/switch.css')).not.toMatch(/@import|url\(/i);
  });
});

describe('one reading line each', () => {
  it('has exactly one import per slot in router.js, and no other line naming slots/', () => {
    const lines = read('app/router.js').split('\n');
    for (const name of SLOTS) {
      expect(lines.filter((l) => l.includes("from './slots/" + name + ".js'")).length).toBe(1);
    }
    expect(lines.filter((l) => l.includes('slots/') && !l.includes('/slots/types.js')).length).toBe(7);
    expect(lines).toContain('export const SLOTS = [registerSlot, cardSlot, sessionSlot, holdSlot, answersSlot, switchSlot, undoSlot];');
  });
  it('changes nothing else in app.css: without its first six lines it is the file this hash was taken of', () => {
    // SHA-256 of site/public/app.css without its first six lines, worked out again when the file is changed on purpose; no git call is made here.
    const REST_OF_APP_CSS = 'da791aa68ddc0aa5693a49e391d00a1a37d11cf35c4a4d13f480fc08f16bff3d';
    const rest = read('app.css').split('\n').slice(6).join('\n');
    expect(createHash('sha256').update(rest).digest('hex')).toBe(REST_OF_APP_CSS);
  });
  it('has the six @import lines first in app.css, in slot order, and no other line naming slots/', () => {
    const lines = read('app.css').split('\n');
    expect(lines.slice(0, 6)).toEqual(SLOTS.map((n) => "@import url('/app/slots/" + n + ".css');"));
    expect(lines.slice(6).filter((l) => l.includes('slots/')).length).toBe(0);
  });
});
