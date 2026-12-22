// @vitest-environment happy-dom
import { exampleDisplay } from '../../format/example-display.ts';
import { h, nothingHere } from '../public/app/h.js';
import { resetChatState } from '../public/app/view-chat.js';
import { load } from '../public/app/router.js';


// The real slots, with a state that switches nothing on: no answering, no registration.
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
const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

beforeEach(() => {
  resetChatState();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});

const SIX_EMPTY = [{}, {}, {}, {}, {}, {}];

async function drawn(hash: string, slots?: object[]) {
  location.hash = hash;
  await load(good, undefined, slots as any);
  await flush();
}

function expectHome() {
  const link = app().querySelector('[data-screen=nothing] a.back');
  expect(link?.getAttribute('href')).toBe('#/');
  expect(link?.textContent).toBe('Home');
}

describe('every "Nothing here." has a Home link', () => {
  it.each(['#/answers', '#/switch'])("the router's %s has a Home link", async (hash) => {
    await drawn(hash, SIX_EMPTY);
    expectHome();
  });
  it('#/confirm with answering off has a Home link', async () => {
    await drawn('#/confirm/q-1/proposed');
    expectHome();
  });
  it('#/register with registration off, and #/register/x, have a Home link', async () => {
    await drawn('#/register');
    expectHome();
    await drawn('#/register/x');
    expectHome();
  });
  it('a redraw draws one Home, not two', async () => {
    await drawn('#/answers', SIX_EMPTY);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await flush();
    expect(app().querySelectorAll('a.back').length).toBe(1);
  });
  it('nothingHere draws the link, then the line in a p', () => {
    const el = nothingHere();
    expect([...el.children].map((c) => c.tagName)).toEqual(['A', 'P']);
    expect(el.textContent).toBe('HomeNothing here.');
  });
});
