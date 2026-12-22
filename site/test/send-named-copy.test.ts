// @vitest-environment happy-dom
import { h } from '../public/app/h.js';
import { exampleDisplay } from '../../format/example-display.ts';
import { resetChatState } from '../public/app/view-chat.js';
import { SIGNIN_ENDED } from '../public/app/copy-help.js';
import { load } from '../public/app/router.js';

const NAMED = (check: string) =>
  `Not sent: the dashboard turned this request away (${check} check). Your sign-in is fine. Copy your message.`;
const st = (display: unknown) => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [],
  previousVisit: null,
  chats: {},
});
const tick = () => new Promise((r) => setTimeout(r, 0));
const type = (el: HTMLTextAreaElement, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const app = () => document.getElementById('app')!;
const composer = () => app().querySelector('.composer')!;
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const setClipboard = (writeText: (t: string) => Promise<void>) =>
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

beforeEach(() => {
  resetChatState();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/chat/q-1';
});

/** Loads the chat, types the draft, taps Send, and answers the POST with `post`. `between` runs while it is in flight. */
const send = async (post: () => Promise<unknown>, draft: string, between?: () => void) => {
  await load(async (url: string, init: any) => {
    if (init?.method === 'POST' && url.startsWith('/api/chat/')) return post() as any;
    return ok(url === '/api/state' ? st(exampleDisplay) : {});
  });
  type(app().querySelector('textarea')!, draft);
  (app().querySelector('button.send') as HTMLButtonElement).click();
  between?.();
  await tick();
  await tick();
};
const named = (check: string) => async () => ({ ok: false, status: 403, json: async () => ({ refused: check }) });
const copyButtons = () => composer().querySelectorAll('button.copy-draft');

describe('a named send refusal offers Copy, with no sign-in line', () => {
  for (const check of ['origin', 'type']) {
    it(`shows the ${check} line and one Copy button, and no sign-in text`, async () => {
      await send(named(check), 'keep me');
      expect(composer().querySelector('.write-failed')!.textContent).toBe(NAMED(check));
      expect(copyButtons().length).toBe(1);
      expect(composer().querySelector('.copy-help p:not(.copy-status)')).toBeNull();
      expect(composer().textContent).not.toContain(SIGNIN_ENDED);
      expect(composer().textContent).not.toMatch(/sign-in has ended/);
    });
  }

  it('writes the field text to the clipboard when Copy is tapped', async () => {
    const writeText = vi.fn(async () => {});
    setClipboard(writeText);
    await send(named('origin'), 'copy this one');
    (composer().querySelector('button.copy-draft') as HTMLButtonElement).click();
    await tick();
    expect(writeText).toHaveBeenCalledWith('copy this one');
  });

  it('draws no Copy button when the field is empty', async () => {
    await send(named('type'), 'gone soon', () => type(app().querySelector('textarea')!, ''));
    expect(composer().querySelector('.write-failed')!.textContent).toBe(NAMED('type'));
    expect(copyButtons().length).toBe(0);
    expect(composer().querySelector('.copy-help')).toBeNull();
  });

  for (const check of ['origin', 'type']) {
    it(`clears the ${check} line and the button when he types`, async () => {
      await send(named(check), 'first');
      expect(copyButtons().length).toBe(1);
      type(app().querySelector('textarea')!, 'first, edited');
      expect(composer().querySelector('.write-failed')).toBeNull();
      expect(composer().querySelector('.copy-help')).toBeNull();
    });
  }
});

describe('the other failures keep what they draw', () => {
  it('a bare 403 still shows the sign-in box', async () => {
    await send(async () => ({ ok: false, status: 403, json: async () => ({}) }), 'bare');
    expect(composer().querySelector('.copy-help p')!.textContent).toBe(SIGNIN_ENDED);
    expect(copyButtons().length).toBe(1);
  });

  it('a 500 shows no Copy button', async () => {
    await send(async () => ({ ok: false, status: 500, json: async () => ({}) }), 'five hundred');
    expect(composer().querySelector('.write-failed')).not.toBeNull();
    expect(copyButtons().length).toBe(0);
  });

  it('a thrown fetch shows no Copy button', async () => {
    await send(() => Promise.reject(new TypeError('network')), 'thrown');
    expect(composer().querySelector('.write-failed')).not.toBeNull();
    expect(copyButtons().length).toBe(0);
  });
});
