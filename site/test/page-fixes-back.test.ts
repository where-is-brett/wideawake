// @vitest-environment happy-dom
import { h } from '../public/app/h.js';
import { exampleDisplay } from '../../format/example-display.ts';
import { resetChatState } from '../public/app/view-chat.js';
import { resetPageMemory, notePlace, sheetBack, chatBack } from '../public/app/view-item.js';
import { load } from '../public/app/router.js';

const st = () => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display: exampleDisplay,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [],
  previousVisit: null,
  chats: {},
});
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const fetcher = async (url: string) => ok(url === '/api/state' ? st() : {});
const app = () => document.getElementById('app')!;
const tick = () => new Promise((r) => setTimeout(r, 0));
const go = async (hash: string) => {
  location.hash = hash;
  window.dispatchEvent(new Event('hashchange'));
  await tick();
};
const href = (sel: string) => app().querySelector(sel)!.getAttribute('href');

beforeEach(() => {
  resetChatState();
  resetPageMemory();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});

describe('Close from a sheet', () => {
  it.each([
    ['Home', '#/', '#/'],
    ['a group', '#/group/alpha', '#/group/alpha'],
    ['the list', '#/list', '#/list'],
  ])('goes back to %s', async (_n, from, to) => {
    location.hash = from;
    await load(fetcher);
    await go('#/item/q-1');
    expect(app().querySelector('[data-screen="item"]')).not.toBeNull();
    expect(href('a.close')).toBe(to);
    expect(href('a.scrim')).toBe(to);
  });

  it('a pasted sheet link closes to the list, and the scrim says so', async () => {
    location.hash = '#/item/q-1';
    await load(fetcher);
    expect(href('a.close')).toBe('#/list');
    expect(href('a.scrim')).toBe('#/list');
    expect(app().querySelector('a.scrim')!.getAttribute('aria-label')).toBe('Back to the list');
  });

  it('any other target becomes a scrim that says Back', async () => {
    location.hash = '#/group/alpha';
    await load(fetcher);
    await go('#/item/q-1');
    expect(app().querySelector('a.scrim')!.getAttribute('aria-label')).toBe('Back');
  });
});

describe('Close from a chat', () => {
  it('chat from a run card returns to that card', async () => {
    location.hash = '#/run/alpha/q-1';
    await load(fetcher);
    await go('#/chat/q-1');
    expect(app().querySelector('[data-screen="chat"]')).not.toBeNull();
    expect(href('a.close')).toBe('#/run/alpha/q-1');
    expect(href('a.scrim')).toBe('#/run/alpha/q-1');
  });

  it('chat from the sheet returns to the sheet', async () => {
    location.hash = '#/list';
    await load(fetcher);
    await go('#/item/q-1');
    await go('#/chat/q-1');
    expect(href('a.close')).toBe('#/item/q-1');
  });

  it('a slot screen between does not become the chat back', async () => {
    location.hash = '#/item/q-1';
    await load(fetcher);
    await go('#/answers');
    await go('#/chat/q-1');
    expect(href('a.close')).toBe('#/item/q-1');
  });

  it('a pasted chat link keeps its own back', async () => {
    location.hash = '#/chat/q-1';
    await load(fetcher);
    expect(href('a.close')).toBe('#/item/q-1');
    expect(href('a.scrim')).toBe('#/item/q-1');
  });
});

describe('the places memory', () => {
  it('has nothing noted after a reset, and the plain defaults', () => {
    notePlace('#/list', 'list', false);
    resetPageMemory();
    expect(sheetBack()).toBe('#/list');
    expect(chatBack('#/decided/q-9')).toBe('#/decided/q-9');
  });

  it('a chat and a slot screen are not noted', () => {
    notePlace('#/group/alpha', 'group', false);
    notePlace('#/chat/q-1', 'chat', false);
    notePlace('#/answers', 'answers', true);
    expect(sheetBack()).toBe('#/group/alpha');
    expect(chatBack('#/x')).toBe('#/group/alpha');
  });
});
