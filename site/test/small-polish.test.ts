// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { exampleDisplay } from '../../format/example-display.ts';
import { renderChat, resetChatState } from '../public/app/view-chat.js';
import { renderTokens } from '../public/app/view-tokens.js';
import { tokensModel } from '../public/app/model.js';

const NOW = new Date(2026, 11, 3, 15, 0, 0);
const state = (over: Record<string, unknown> = {}) => ({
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
const draw = (st: unknown = state()) => renderChat(st as any, 'q-1', NOW, act);
const type = (el: HTMLTextAreaElement, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const withUsage = (outputByDay: { day: string; output: number }[]) =>
  state({ display: { ...exampleDisplay, usage: { ...exampleDisplay.usage!, outputByDay } } });

beforeEach(() => resetChatState());

describe('the chat', () => {
  it('the chat counter is drawn only from 1,800 characters', () => {
    const root = draw();
    const field = root.querySelector('textarea') as HTMLTextAreaElement;
    const count = root.querySelector('.count')!;
    type(field, 'a'.repeat(1799));
    expect(count.textContent).toBe('');
    type(field, 'a'.repeat(1800));
    expect(count.textContent).toBe('1800 / 2000');
    type(field, 'a'.repeat(2001));
    expect(count.textContent).toBe('2001 / 2000');
    expect(count.classList.contains('over')).toBe(true);
  });

  it('Send carries role-secondary and keeps send', () => {
    const b = draw().querySelector('button.send')!;
    expect(b.classList.contains('role-secondary')).toBe(true);
    expect(b.classList.contains('send')).toBe(true);
  });

  it('UNVERIFIED is unchanged in words and place', () => {
    const chats = { 'q-1': { settledAt: null, messages: [{ id: 'm-1', item: 'q-1', from: 'lead', text: 'Hello', at: new Date(2026, 11, 3, 10, 0, 0).toISOString(), pickedUpAt: null }] } };
    const tag = draw(state({ chats })).querySelector('.bubble .unverified')!;
    expect(tag.textContent).toBe('Unverified text from the Mac');
    expect(tag.parentElement!.firstElementChild).toBe(tag);
    expect(tag.parentElement!.textContent).toBe('Unverified text from the MacHello');
  });
});

describe('the token days', () => {
  it('tokensModel marks each day known or not', () => {
    const m = tokensModel(withUsage([{ day: '2026-12-01', output: 0 }, { day: '2026-12-02', output: 5 }]) as any)!;
    expect(m.days.map((d: any) => d.known)).toEqual([false, true, true, false, false, false, false]);
  });

  it('a day with no figure carries data-known="false", a known zero day does not', () => {
    const root = renderTokens(withUsage([{ day: '2026-12-01', output: 0 }]) as any);
    const days = [...root.querySelectorAll('.day')];
    expect(days[0]!.getAttribute('data-known')).toBe('false');
    expect(days[1]!.hasAttribute('data-known')).toBe(false);
  });
});

describe('index.html', () => {
  it('has the status-bar meta after apple-mobile-web-app-capable', () => {
    const html = readFileSync('site/public/index.html', 'utf8');
    expect(html).toContain(
      '<meta name="apple-mobile-web-app-capable" content="yes">\n<meta name="apple-mobile-web-app-status-bar-style" content="default">',
    );
  });
});
