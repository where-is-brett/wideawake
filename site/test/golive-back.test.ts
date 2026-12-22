// @vitest-environment happy-dom
// Every full screen but Home has a back control at the top left, named for its parent; sheets keep Close.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplay } from '../../format/example-display.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import { base64urlEncode } from '../public/app/contract.js';
import { nothingHere } from '../public/app/h.js';
import { runOrder } from '../public/app/model.js';
import { load } from '../public/app/router.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { CANCEL, renderConfirm, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { renderChat, resetChatState } from '../public/app/view-chat.js';
import { renderDecided, renderDecidedItem } from '../public/app/view-decided.js';
import { renderGroup } from '../public/app/view-group.js';
import { renderList } from '../public/app/view-list.js';
import { renderTokens } from '../public/app/view-tokens.js';
import { renderItem, resetPageMemory } from '../public/app/view-item.js';
import { resetRegisterState, useRegisterDeps } from '../public/app/view-register.js';
import { renderRun } from '../public/app/view-run.js';
import { plugSwitch, renderSwitch, resetSwitchState } from '../public/app/view-switch.js';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { fakeCredentials } from './fake-authenticator.ts';
import { switchDeps } from './fake-switch.ts';


const T0 = new Date('2026-12-02T22:00:00Z');
const NOW = new Date(2026, 11, 3, 15, 0, 0);
const HOST = 'dash.example.test';
const END = '#end';
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const sleep = (ms: number) => new Promise<void>((resolve) => realSetTimeout(resolve, ms));
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const settle = async (rounds = 40) => {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r));
};

const plain = (over: Record<string, unknown> = {}) => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display: exampleDisplay,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
  ...over,
});
const act: any = { hold: async () => ({ ok: true }), lift: async () => ({ ok: true }), send: async () => ({ ok: true }) };
const app = () => document.getElementById('app')!;
const text = (n: Element | null | undefined) => n?.textContent ?? '';

/** The screen's own back control, its first child. */
const backOf = (card: Element) => {
  const first = card.firstElementChild;
  expect(first, 'a first child').not.toBeNull();
  expect(first!.tagName).toBe('A');
  expect(first!.classList.contains('back')).toBe(true);
  expect(first!.getAttribute('href')).toBe('#/');
  expect(text(first)).toBe('Home');
  return first!;
};

// load() adds window and document listeners it never removes; take them off after each test.
const added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
function track(target: EventTarget) {
  const real = target.addEventListener.bind(target);
  vi.spyOn(target, 'addEventListener').mockImplementation((type: string, fn: any, opts?: any) => {
    added.push([target, type, fn]);
    real(type, fn, opts);
  });
}

beforeEach(() => {
  track(window);
  track(document);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetPageMemory();
  resetChatState();
  resetCardState();
  resetSwitchState();
  resetRegisterState();
  const main = document.createElement('main');
  main.id = 'app';
  document.body.replaceChildren(main);
  location.hash = '#/';
  setVisibility('visible');
});
afterEach(() => {
  plugSwitch(null);
  useIdbFactory(null);
  resetSwitchState();
  resetRegisterState();
  resetCardState();
  for (const [target, type, fn] of added.splice(0)) target.removeEventListener(type, fn);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the run head starts with ‹ Home', () => {
  const top = runOrder(exampleDisplay as never, null, new Set());
  const inAlpha = runOrder(exampleDisplay as never, 'alpha', new Set());
  const cases: [string, () => HTMLElement][] = [
    ['a card from #/run', () => renderRun(plain() as never, null, top[0]!, NOW)],
    ['the end screen from #/run', () => renderRun(plain() as never, null, END, NOW)],
    ['a card from a group\'s run', () => renderRun(plain() as never, 'alpha', inAlpha[0]!, NOW)],
    ['the end screen from a group\'s run', () => renderRun(plain() as never, 'alpha', END, NOW)],
  ];
  it.each(cases)('%s', (_name, draw) => {
    const head = draw().querySelector('.run-head')!;
    const first = head.firstElementChild!;
    expect(first.tagName).toBe('A');
    expect(first.classList.contains('run-home')).toBe(true);
    expect(first.getAttribute('href')).toBe('#/');
    expect(text(first)).toBe('Home');
    expect(head.querySelector('a[href="#/list"]')).toBeNull();
  });
});

describe('a card with nothing to show starts with ‹ Home', () => {
  it('nothing here starts with ‹ Home', () => {
    const card = nothingHere();
    const back = backOf(card);
    const lines = [...card.querySelectorAll('p')].map(text);
    expect(lines).toEqual(['Nothing here.']);
    expect(back.compareDocumentPosition(card.querySelector('p')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.querySelector('.plain-link')).toBeNull();
    expect(card.querySelectorAll('a').length).toBe(1);
  });

  it('the chat\'s not-found card starts with ‹ Home', () => {
    const card = renderChat(plain() as never, 'no-such-item', NOW, act);
    expect(card.getAttribute('data-screen')).toBe('chat');
    backOf(card);
    expect(text(card)).toContain('Nothing here.');
    expect(card.querySelector('.plain-link')).toBeNull();
    expect(card.querySelectorAll('a').length).toBe(1);
  });

  it('the chat\'s left card starts with ‹ Home, then the kept text and Copy, with no bottom Home', () => {
    const sheet = renderChat(plain() as never, 'q-1', NOW, act);
    const field = sheet.querySelector('textarea') as HTMLTextAreaElement;
    field.value = 'My kept words';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    const gone = plain({ display: { ...exampleDisplay, items: exampleDisplay.items.filter((i) => i.id !== 'q-1') } });
    const card = renderChat(gone as never, 'q-1', NOW, act);
    backOf(card);
    expect(text(card.querySelector('.kept-text'))).toBe('My kept words');
    expect(text(card.querySelector('button.copy-draft'))).toBe('Copy');
    expect(card.lastElementChild!.tagName).not.toBe('A');
    expect(card.querySelector('.plain-link')).toBeNull();
    expect(card.querySelectorAll('a').length).toBe(1);
  });

  it('the item\'s no-longer-waiting card starts with ‹ Home', () => {
    const card = renderItem(plain() as never, 'no-such-item', NOW);
    expect(card.getAttribute('data-screen')).toBe('item');
    backOf(card);
    expect(text(card)).toContain('That one is no longer waiting.');
    expect(card.querySelector('.plain-link')).toBeNull();
    expect(card.querySelectorAll('a').length).toBe(1);
  });

  it('the decided item\'s no-longer-here card starts with ‹ Decided for you, with no bottom link', () => {
    const card = renderDecidedItem(plain() as never, 'no-such-item');
    expect(card.getAttribute('data-screen')).toBe('decided-item');
    const first = card.firstElementChild!;
    expect(first.tagName).toBe('A');
    expect(first.classList.contains('back')).toBe(true);
    expect(first.getAttribute('href')).toBe('#/decided');
    expect(text(first)).toBe('Decided for you');
    expect(text(card)).toBe('Decided for youThat one is no longer here.');
    expect(card.querySelector('.plain-link')).toBeNull();
    expect(card.querySelectorAll('a').length).toBe(1);
  });
});

describe('a screen with no display yet starts with its back control', () => {
  const none = () => plain({ display: null }) as never;
  const cases: [string, () => HTMLElement, string, string, string][] = [
    ['the list', () => renderList(none()), 'list', '#/', 'Home'],
    ['a group', () => renderGroup(none(), 'g-1'), 'group', '#/', 'Home'],
    ['an item', () => renderItem(none(), 'q-1', NOW), 'item', '#/', 'Home'],
    ['the run', () => renderRun(none(), null, null, NOW), 'run', '#/', 'Home'],
    ['tokens', () => renderTokens(none()), 'tokens', '#/', 'Home'],
    ['decided for you', () => renderDecided(none()), 'decided', '#/', 'Home'],
    ['a decided item', () => renderDecidedItem(none(), 'q-1'), 'decided-item', '#/decided', 'Decided for you'],
  ];
  it.each(cases)('%s', (_name, draw, screen, href, name) => {
    const card = draw();
    expect(card.getAttribute('data-screen')).toBe(screen);
    const first = card.firstElementChild!;
    expect(first.tagName).toBe('A');
    expect(first.classList.contains('back')).toBe(true);
    expect(first.getAttribute('href')).toBe(href);
    expect(text(first)).toBe(name);
    expect(text(card)).toBe(name + 'Nothing here yet.');
  });
});

describe('the register form starts with ‹ Home', () => {
  it('with registration on, the section\'s first child is a back link to Home', async () => {
    const key = await madeUpKey();
    const credentials = fakeCredentials({ hostname: HOST, origin: 'https://' + HOST, key });
    const post = async () => ({
      status: 201,
      ended: false,
      body: { challenge: base64urlEncode(new Uint8Array(32).fill(7)), rpId: HOST, userId: base64urlEncode(new Uint8Array(16).fill(9)) },
    });
    useRegisterDeps({ post, credentials } as never);
    location.hash = '#/register';
    const state = plain({ registration: true, rpId: HOST });
    const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
    await load((async (url: string) => ok(url === '/api/state' ? state : {})) as never);
    await settle();
    const section = app().querySelector('section[data-screen="register"]')!;
    expect(section, 'the register section').not.toBeNull();
    backOf(section);
    expect(section.querySelector('button.button')).not.toBeNull();
  });
});

describe('sheets and the other screens keep what they have', () => {
  it('the item sheet, the decided sheet and the chat sheet draw no back control and keep Close', () => {
    const sheets = [
      renderItem(plain() as never, 'q-1', NOW),
      renderDecidedItem(plain() as never, 'd-1'),
      renderChat(plain() as never, 'q-1', NOW, act),
    ];
    for (const s of sheets) {
      expect(s.classList.contains('sheet'), s.getAttribute('data-screen') ?? '').toBe(true);
      expect(s.querySelector('a.back')).toBeNull();
      expect(s.querySelector('a.close')).not.toBeNull();
    }
  });

  it('the switch\'s on form draws no back control', async () => {
    const f = await switchDeps();
    plugSwitch(f.deps as any);
    const state = answeringState({ answering: { ...ANSWERING_ON, mode: 'on', offOffered: true } });
    const node = renderSwitch(state, f.actions as any) as HTMLElement;
    for (let i = 0; i < 30; i++) {
      await flush();
      await sleep(1);
    }
    expect(node.getAttribute('data-screen')).toBe('switch-page');
    expect(node.querySelector('a.back')).toBeNull();
  });

  it('the confirmation screen draws no back control and keeps Cancel', async () => {
    const f = await fakeDeps({});
    useAnswering(f.deps);
    const node = renderConfirm(answeringState(), 'v2-confirm', 'proposed', {}) as HTMLElement;
    app().replaceChildren(node);
    await flush();
    expect(node.getAttribute('data-screen')).toBe('confirm');
    expect(node.querySelector('a.back')).toBeNull();
    expect([...node.querySelectorAll('button')].some((b) => b.textContent === CANCEL)).toBe(true);
  });
});

describe('no back control uses history', () => {
  it('no back control\'s file uses history', () => {
    const dir = 'site/public/app';
    // The files that draw back controls; view-switch.js's approved Escape handler is not one of them.
    const files = [
      'h.js', 'view-run.js', 'view-chat.js', 'view-item.js', 'view-register.js', 'view-list.js', 'view-group.js',
      'view-tokens.js', 'view-decided.js', 'view-answers.js', 'view-settings.js',
    ];
    const hits = files.filter((f) => /history\.(back|go)\b/.test(readFileSync(dir + '/' + f, 'utf8')));
    expect(hits).toEqual([]);
  });
});
