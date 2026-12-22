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
const answer = (status: number) =>
  status === 200 ? { ok: true, status, json: async () => st } : { ok: false, status, json: async () => ({}) };

beforeEach(() => {
  resetChatState();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/chat/q-1';
});

/** After load, every /api/state request waits until the test answers it. */
const setup = async () => {
  let held = false;
  const pending: Array<(status: number) => void> = [];
  const reload = vi.fn();
  const handle = await load((url: string) => {
    if (url !== '/api/state') return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    if (!held) return Promise.resolve(answer(200));
    return new Promise((resolve) => pending.push((status) => resolve(answer(status))));
  }, reload);
  return {
    handle,
    reload,
    pending,
    hold: () => (held = true),
    answerNow: async (i: number, status: number) => {
      pending[i](status);
      await tick();
      await tick();
    },
  };
};
const retry = () => app().querySelector('.notice button') as HTMLButtonElement;
const draftBox = () => app().querySelector('textarea') as HTMLTextAreaElement;
const failTheFirstRefresh = async (s: Awaited<ReturnType<typeof setup>>) => {
  s.hold();
  const p = s.handle.refresh();
  s.pending[0](503);
  await p;
  s.pending.length = 0;
  expect(app().textContent).toContain("Couldn't refresh just now");
};

describe('a retry that is answered differently from the failure before it', () => {
  it('after a 503, a retry that gets a 403 makes the notice reload on Retry and show the Copy help', async () => {
    const s = await setup();
    type(draftBox(), 'my draft');
    await failTheFirstRefresh(s);
    expect(app().querySelector('.copy-help')).toBeNull();
    retry().click();
    await s.answerNow(0, 403);
    expect(app().textContent).toContain("Couldn't refresh just now");
    expect(app().querySelector('.copy-help')).not.toBeNull();
    expect(draftBox().value).toBe('my draft');
    retry().click();
    expect(s.reload).toHaveBeenCalledTimes(1);
  });
});

describe('Retry pressed twice while the first is in flight', () => {
  it('an older failure arriving last does not bring the notice back', async () => {
    const s = await setup();
    type(draftBox(), 'my draft');
    await failTheFirstRefresh(s);
    const button = retry();
    button.click();
    button.click();
    expect(s.pending.length).toBe(2);
    await s.answerNow(1, 200);
    expect(app().textContent).not.toContain("Couldn't refresh");
    await s.answerNow(0, 503);
    expect(app().textContent).not.toContain("Couldn't refresh");
    expect(draftBox().value).toBe('my draft');
    expect(s.reload).not.toHaveBeenCalled();
  });

  it('an older success arriving last does not hide the later failure', async () => {
    const s = await setup();
    type(draftBox(), 'my draft');
    await failTheFirstRefresh(s);
    const button = retry();
    button.click();
    button.click();
    await s.answerNow(1, 503);
    await s.answerNow(0, 200);
    expect(app().textContent).toContain("Couldn't refresh just now");
    expect(draftBox().value).toBe('my draft');
    expect(s.reload).not.toHaveBeenCalled();
  });
});
