// @vitest-environment happy-dom
import { exampleDisplay } from '../../format/example-display.ts';
import { holdsOf, listModel, repliesOf, runOrder } from '../public/app/model.js';
import { renderItem } from '../public/app/view-item.js';
import { renderList } from '../public/app/view-list.js';
import { renderRun } from '../public/app/view-run.js';

const state = (over: Record<string, unknown> = {}) => ({
  me: { label: 'Me', owner: true },
  chat: false,
  display: exampleDisplay,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
  ...over,
});

describe('holds in the model', () => {
  it('moves a held item to the bottom of its group and the end of the run', () => {
    const display = exampleDisplay;
    const first = 'q-1';
    const groups = listModel(display, new Set([first]));
    const alpha = groups.find((g) => g.group.id === 'alpha')!;
    expect(alpha.items.map((i) => i.id)).toEqual(['q-2', 'q-7', 'q-1']);
    expect(alpha.items.map((i) => i.held)).toEqual([false, false, true]);
    for (const g of groups) if (g.group.id !== 'alpha') expect(g.items.every((i) => i.held === false)).toBe(true);
    const plain = runOrder(display, null);
    const held = runOrder(display, null, new Set([first]));
    expect(held.at(-1)).toBe(first);
    expect(held.length).toBe(plain.length);
  });

  it('ignores holds while chat is off or the reader is not the owner', () => {
    expect(holdsOf(state({ chat: true, holds: ['q-1'] })).has('q-1')).toBe(true);
    expect(holdsOf(state({ chat: false, holds: ['q-1'] })).size).toBe(0);
    expect(holdsOf(state({ chat: true, me: { label: 'Me', owner: false }, holds: ['q-1'] })).size).toBe(0);
  });

  it('marks a reply for you only on an unsettled chat whose newest message is not his', () => {
    const msg = (from: string) => ({ id: 'm', item: 'q-1', from, text: 't', at: '2026-12-02T10:00:00Z', pickedUpAt: null });
    const chats = (settledAt: string | null, last: string) => ({ 'q-1': { settledAt, messages: [msg('Me'), msg(last)] } });
    expect(repliesOf(state({ chat: true, chats: chats(null, 'Lead') })).has('q-1')).toBe(true);
    expect(repliesOf(state({ chat: true, chats: chats(null, 'Me') })).size).toBe(0);
    expect(repliesOf(state({ chat: true, chats: chats('2026-12-02T11:00:00Z', 'Lead') })).size).toBe(0);
    expect(repliesOf(state({ chat: false, chats: chats(null, 'Lead') })).size).toBe(0);
  });
});

describe('chat off shows no trace of Chat or Not now', () => {
  it('has neither the text nor the elements on the sheet, the run and the list', () => {
    const off = state({ chat: false, holds: ['q-1'] });
    const order = runOrder(exampleDisplay, null);
    for (const root of [renderItem(off, 'q-1'), renderRun(off, null, order[0]!), renderList(off)]) {
      expect(root.textContent).not.toContain('Not now');
      expect(root.textContent).not.toContain('Chat');
      expect(root.textContent).not.toContain('Bring back');
      expect(root.querySelector('a.later-chat, a[href^="#/chat/"], .later, .later-hold, .later-lift, .held-tag, .reply-tag')).toBeNull();
    }
  });
});
