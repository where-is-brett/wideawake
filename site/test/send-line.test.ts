// @vitest-environment happy-dom
import { failureText } from '../public/app/write.js';
import { h } from '../public/app/h.js';
import { exampleDisplay } from '../../format/example-display.ts';
import { resetChatState } from '../public/app/view-chat.js';
import { load } from '../public/app/router.js';

const LINE = "Not sent: couldn't reach the dashboard. Your message is still here. Try again.";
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
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

beforeEach(() => {
  resetChatState();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/chat/q-1';
});

describe('the send failed line', () => {
  it('is exactly the try-again line', () => {
    expect(failureText('send', 'failed')).toBe(LINE);
  });

  it('gives no reload or sign-in advice', () => {
    expect(failureText('send', 'failed')).not.toMatch(/reload/i);
    expect(failureText('send', 'failed')).not.toMatch(/sign in/i);
  });

  const sendWith = async (post: () => Promise<unknown>, draft: string) => {
    await load(async (url: string, init: any) => {
      if (init?.method === 'POST' && url.startsWith('/api/chat/')) return post() as any;
      return ok(url === '/api/state' ? st(exampleDisplay) : {});
    });
    type(app().querySelector('textarea')!, draft);
    (app().querySelector('button.send') as HTMLButtonElement).click();
    await tick();
    await tick();
  };
  const expectKept = (draft: string) => {
    expect(app().querySelector('.write-failed')!.textContent).toBe(LINE);
    expect((app().querySelector('textarea') as HTMLTextAreaElement).value).toBe(draft);
    expect(app().querySelector('.copy-help')).toBeNull();
  };

  it('is drawn after a 500, with the draft kept and no sign-in help', async () => {
    await sendWith(async () => ({ ok: false, status: 500, json: async () => ({}) }), 'keep this');
    expectKept('keep this');
  });

  it('is drawn after a thrown fetch, with the draft kept and no sign-in help', async () => {
    await sendWith(() => Promise.reject(new TypeError('network')), 'keep this too');
    expectKept('keep this too');
  });
});
