// @vitest-environment happy-dom
import { exampleDisplay } from '../../format/example-display.ts';
import { renderDecided } from '../public/app/view-decided.js';
import { renderDecidedItem } from '../public/app/view-decided.js';
import { decidedItemModel } from '../public/app/model.js';

const state = (over: Record<string, unknown> = {}) => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display: exampleDisplay,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {} as Record<string, unknown>,
  ...over,
});
const text = (n: Element) => n.textContent ?? '';

describe('decidedItemModel', () => {
  it('gives the group, the text and the day, or null for an unknown id', () => {
    expect(decidedItemModel(exampleDisplay, 'd-1')).toEqual({ id: 'd-1', groupName: 'Alpha', text: 'The form is a single page.', day: '29 Nov 2026' });
    expect(decidedItemModel(exampleDisplay, 'd-2')!.groupName).toBe(exampleDisplay.vocab.looseGroup);
    expect(decidedItemModel(exampleDisplay, 'nope')).toBeNull();
  });
});

describe('decided rows while chat is on', () => {
  it('a row opens its sheet', () => {
    const root = renderDecided(state());
    const links = [...root.querySelectorAll('a.decided-row')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['#/decided/d-1', '#/decided/d-2']);
    expect(text(links[0]!.querySelector('.decided-text')!)).toBe('The form is a single page.');
  });

  it('a row with a reply for him carries the tag, and the others do not', () => {
    const chats = { 'd-1': { settledAt: null, messages: [{ from: 'The lead', text: 'ok', at: '2026-12-02T10:00:00Z', pickedUpAt: null }] } };
    const root = renderDecided(state({ chats }));
    const rows = [...root.querySelectorAll('.decided-row')];
    expect(text(rows[0]!.querySelector('.reply-tag')!)).toBe('Reply for you');
    expect(rows[1]!.querySelector('.reply-tag')).toBeNull();
  });

  it('with chat off, rows stay plain and carry no tag', () => {
    const root = renderDecided(state({ chat: false }));
    expect(root.querySelectorAll('a.decided-row').length).toBe(0);
    expect(root.querySelectorAll('.reply-tag').length).toBe(0);
  });
});

describe('renderDecidedItem', () => {
  it('has one button, Chat, and nothing to answer', () => {
    const root = renderDecidedItem(state(), 'd-1');
    expect(root.getAttribute('data-screen')).toBe('decided-item');
    expect(root.classList.contains('sheet')).toBe(true);
    expect(root.querySelector('a.scrim')!.getAttribute('href')).toBe('#/decided');
    expect(root.querySelector('a.close')!.getAttribute('href')).toBe('#/decided');
    expect(text(root.querySelector('.capsule')!)).toBe('Alpha');
    expect(text(root.querySelector('h2.question')!)).toBe('The form is a single page.');
    expect(text(root)).toContain('Decided for you · 29 Nov 2026');
    expect(text(root)).toContain('This stands unless you change it.');
    const bar = root.querySelector('.answer-bar')!;
    expect(bar.querySelectorAll('a, button').length).toBe(1);
    const chat = bar.querySelector('a.later-chat')!;
    expect(text(chat)).toBe('Chat');
    expect(chat.getAttribute('href')).toBe('#/chat/d-1');
    expect(text(root)).not.toMatch(/Not now|Copy|Answer in/);
  });

  it('has no Chat and no bar with chat off', () => {
    const root = renderDecidedItem(state({ chat: false }), 'd-1');
    expect(root.querySelector('.answer-bar')).toBeNull();
    expect(text(root)).not.toContain('Chat');
  });

  it('says so for an unknown id, with a way back', () => {
    const root = renderDecidedItem(state(), 'nope');
    expect(text(root)).toContain('That one is no longer here.');
    expect(root.querySelector('a')!.getAttribute('href')).toBe('#/decided');
  });
});
