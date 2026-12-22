// @vitest-environment happy-dom
// The chat status line under his own messages: Delivered, replying (with moving dots), Read. Made-up chats, a fixed now.
import { readFileSync } from 'node:fs';
import { afterEach, vi } from 'vitest';
import { exampleDisplay } from '../../format/example-display.ts';
import { answeringState } from './fake-answering.ts';
import { renderChat, resetChatState } from '../public/app/view-chat.js';

const NOW = new Date(2026, 11, 3, 15, 0, 0);
const at = (hh: number, mm: number, ss = 0) => new Date(2026, 11, 3, hh, mm, ss).toISOString();
const msg = (id: number, from: string, textIn: string, when: string, pickedUpAt: string | null = null) => ({
  id: 'm-' + id,
  item: 'q-1',
  from,
  text: textIn,
  at: when,
  pickedUpAt,
});
const state = (chats: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display: exampleDisplay,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats,
  ...over,
});
const act = { hold: async () => ({ ok: true }), lift: async () => ({ ok: true }), send: async () => ({ ok: true }) } as any;
const draw = (st: unknown, now: Date = NOW) => renderChat(st as any, 'q-1', now, act);
const lines = (root: Element) => [...root.querySelectorAll('.msg.mine .receipt')];
const text = (n: Element) => n.textContent ?? '';
const chatOf = (messages: unknown[], settledAt: string | null = null) => ({ 'q-1': { settledAt, messages } });

beforeEach(() => resetChatState());
afterEach(() => {
  vi.useRealTimers();
  resetChatState();
});

describe('the chat status line', () => {
  it('delivered before pick-up', () => {
    const root = draw(state(chatOf([msg(1, 'Me', 'hello', at(14, 55))])));
    expect(lines(root).map(text)).toEqual(['Delivered · 14:55']);
    expect(root.querySelector('.dot')).toBeNull();
  });

  it('replying on the last picked-up message with no later lead reply, with three aria-hidden dots in a polite live region', () => {
    const root = draw(state(chatOf([msg(1, 'Me', 'hello', at(14, 55), at(14, 58))])));
    const line = lines(root)[0]!;
    expect(text(line)).toBe('The coordinator is replying');
    expect(line.getAttribute('aria-live')).toBe('polite');
    const dots = [...line.querySelectorAll('.dot')];
    expect(dots.length).toBe(3);
    for (const d of dots) expect(d.getAttribute('aria-hidden')).toBe('true');
  });

  it('read once a later lead reply exists', () => {
    const root = draw(state(chatOf([msg(1, 'Me', 'hello', at(14, 55), at(14, 58)), msg(2, 'lead', 'ok', at(14, 59))])));
    expect(lines(root).map(text)).toEqual(['Read by the coordinator · 14:58']);
    expect(root.querySelector('.dot')).toBeNull();
  });

  it('read when settled', () => {
    const root = draw(state(chatOf([msg(1, 'Me', 'hello', at(14, 55), at(14, 58))], at(14, 59))));
    expect(lines(root).map(text)).toEqual(['Read by the coordinator · 14:58']);
    expect(root.querySelector('.dot')).toBeNull();
  });

  it('read after 10 minutes, and still replying one second before', () => {
    const justIn = draw(state(chatOf([msg(1, 'Me', 'hello', at(14, 50), at(14, 50, 1))])));
    expect(lines(justIn).map(text)).toEqual(['The coordinator is replying']);
    const out = draw(state(chatOf([msg(1, 'Me', 'hello', at(14, 49), at(14, 50))])));
    expect(lines(out).map(text)).toEqual(['Read by the coordinator · 14:50']);
    expect(out.querySelector('.dot')).toBeNull();
  });

  it('only the last mine message can be replying', () => {
    const root = draw(
      state(chatOf([msg(1, 'Me', 'one', at(14, 52), at(14, 53)), msg(2, 'Me', 'two', at(14, 55), at(14, 58))])),
    );
    expect(lines(root).map(text)).toEqual(['Read by the coordinator · 14:53', 'The coordinator is replying']);
    expect(root.querySelectorAll('.dot').length).toBe(3);
  });

  it('a lead reply before his last message does not stop the replying line', () => {
    const root = draw(state(chatOf([msg(1, 'lead', 'hi', at(14, 50)), msg(2, 'Me', 'two', at(14, 55), at(14, 58))])));
    expect(lines(root).map(text)).toEqual(['The coordinator is replying']);
  });

  it('the sheet redraws at the 10-minute mark', () => {
    vi.useFakeTimers();
    const root = draw(state(chatOf([msg(1, 'Me', 'hello', at(14, 54), at(14, 55))])));
    document.body.append(root);
    expect(lines(root).map(text)).toEqual(['The coordinator is replying']);
    vi.advanceTimersByTime(5 * 60_000 - 1000);
    expect(lines(root).map(text)).toEqual(['The coordinator is replying']);
    vi.advanceTimersByTime(1000);
    expect(lines(root).map(text)).toEqual(['Read by the coordinator · 14:55']);
    expect(root.querySelector('.dot')).toBeNull();
    root.remove();
  });

  it('a sheet that has left the page redraws nothing and a new draw ends the old timer', () => {
    vi.useFakeTimers();
    const first = draw(state(chatOf([msg(1, 'Me', 'hello', at(14, 55), at(14, 56))])));
    document.body.append(first);
    const second = draw(state(chatOf([msg(1, 'Me', 'hello', at(14, 55), at(14, 56))])));
    first.remove();
    document.body.append(second);
    vi.advanceTimersByTime(6 * 60_000);
    expect(lines(first).map(text)).toEqual(['The coordinator is replying']);
    expect(lines(second).map(text)).toEqual(['Read by the coordinator · 14:56']);
    second.remove();
  });

  it('no "next at work" line remains, nor the old receipts', () => {
    const states = [
      chatOf([msg(1, 'Me', 'hello', at(14, 55))]),
      chatOf([msg(1, 'Me', 'hello', at(14, 55), at(14, 58))]),
      chatOf([msg(1, 'Me', 'hello', at(14, 55), at(14, 58)), msg(2, 'lead', 'ok', at(14, 59))]),
    ];
    for (const chats of states) {
      const root = draw(state(chats));
      expect(root.querySelector('.sent-line')).toBeNull();
      expect(text(root)).not.toContain('next at work');
      expect(text(root)).not.toMatch(/Sent · |Picked up · /);
    }
  });
});

describe('the empty chat line', () => {
  const answering = (chats: Record<string, unknown> = {}) => answeringState({ chat: true, chats });
  const empty = (id: string, st: unknown) => renderChat(st as any, id, NOW, act).querySelector('.empty-chat');
  it('empty line on a tap card', () => {
    const line = empty('v2-tap', answering());
    expect(text(line!)).toBe('No messages yet. Ask the coordinator anything about this decision. To decide, tap an option on the card.');
  });
  it('empty line on a confirm card is the tap card\'s too', () => {
    expect(text(empty('v2-confirm', answering())!)).toBe(
      'No messages yet. Ask the coordinator anything about this decision. To decide, tap an option on the card.',
    );
  });
  it('empty line on a session card and on a decided row keeps today\'s words', () => {
    const today = "No messages yet. A message here is not an answer: answer in the coordinator's session.";
    expect(text(empty('v2-session', answering())!)).toBe(today);
    expect(text(empty('d-1', answering())!)).toBe(today);
    expect(text(empty('q-1', state())!)).toBe(today);
  });
  it('no empty line once there is a message', () => {
    const chats = { 'v2-tap': { settledAt: null, messages: [{ ...msg(1, 'Me', 'hi', at(14, 55)), item: 'v2-tap' }] } };
    expect(empty('v2-tap', answering(chats))).toBeNull();
  });
});

describe('card.css and the dots', () => {
  const css = readFileSync(process.cwd() + '/site/public/app/slots/card.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  it('card.css stills the dots under reduced motion', () => {
    const at = css.indexOf('@media (prefers-reduced-motion: reduce)');
    expect(at).toBeGreaterThanOrEqual(0);
    const block = css.slice(at, css.indexOf('}\n}', at) + 3);
    expect(block).toMatch(/\.dot[^{]*\{[^}]*animation:\s*none/);
    expect(block).toMatch(/opacity:\s*0?\.\d+/);
  });
  it('the dots fade by opacity alone', () => {
    const frames = /@keyframes\s+[\w-]+\s*\{([\s\S]*?)\}\s*\}/.exec(css);
    expect(frames).not.toBeNull();
    const props = [...frames![1]!.matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]);
    expect(new Set(props)).toEqual(new Set(['opacity']));
    expect(css).toMatch(/\.dot[^{]*\{[^}]*animation:[^;}]*1\.2s/);
  });
});
