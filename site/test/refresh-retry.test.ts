// @vitest-environment happy-dom
import { h } from '../public/app/h.js';
import { exampleDisplay } from '../../format/example-display.ts';
import { resetChatState } from '../public/app/view-chat.js';
import { load } from '../public/app/router.js';

const st = {
  me: { label: 'Me', owner: true },
  chat: true,
  display: exampleDisplay,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [],
  previousVisit: null,
  chats: {},
};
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

type Mode = 'ok' | 503 | 403 | 'throw';
const setup = async () => {
  let mode: Mode = 'ok';
  let stateCalls = 0;
  const reload = vi.fn();
  const handle = await load(async (url: string) => {
    if (url !== '/api/state') return ok({});
    stateCalls += 1;
    if (mode === 'throw') throw new TypeError('network');
    if (mode === 'ok') return ok(st);
    return { ok: false, status: mode, json: async () => ({}) };
  }, reload);
  return {
    handle,
    reload,
    calls: () => stateCalls,
    set: (m: Mode) => (mode = m),
  };
};
const retry = () => app().querySelector('.notice button') as HTMLButtonElement;
const draftBox = () => app().querySelector('textarea') as HTMLTextAreaElement;

describe('Retry after a refresh that failed for a reason other than a 403', () => {
  for (const [name, bad] of [['a 503', 503], ['a thrown fetch', 'throw']] as const) {
    it(`re-runs the refresh, not a reload, and keeps the draft, after ${name}`, async () => {
      const s = await setup();
      type(draftBox(), 'my draft');
      s.set(bad);
      await s.handle.refresh();
      expect(app().textContent).toContain("Couldn't refresh just now");
      expect(draftBox().value).toBe('my draft');
      const before = s.calls();
      s.set('ok');
      retry().click();
      await tick();
      await tick();
      expect(s.reload).not.toHaveBeenCalled();
      expect(s.calls()).toBe(before + 1);
      expect(app().textContent).not.toContain("Couldn't refresh");
      expect(draftBox().value).toBe('my draft');
    });
  }

  it('leaves the notice and the draft when the retry fails again, still without a reload', async () => {
    const s = await setup();
    type(draftBox(), 'my draft');
    s.set(503);
    await s.handle.refresh();
    const before = s.calls();
    retry().click();
    await tick();
    await tick();
    expect(s.reload).not.toHaveBeenCalled();
    expect(s.calls()).toBe(before + 1);
    expect(app().textContent).toContain("Couldn't refresh just now");
    expect(draftBox().value).toBe('my draft');
    expect(app().querySelector('.copy-help')).toBeNull();
  });
});

describe('Retry after a 403 refresh', () => {
  it('still reloads the page, once', async () => {
    const s = await setup();
    type(draftBox(), 'my draft');
    s.set(403);
    await s.handle.refresh();
    const before = s.calls();
    retry().click();
    await tick();
    expect(s.reload).toHaveBeenCalledTimes(1);
    expect(s.calls()).toBe(before);
  });
});
