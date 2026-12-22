// @vitest-environment happy-dom
import { h } from '../public/app/h.js';
import { exampleDisplay } from '../../format/example-display.ts';
import { resetChatState } from '../public/app/view-chat.js';
import { load } from '../public/app/router.js';
import { makeActions } from '../public/app/write.js';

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
const REDIRECT = { ok: false, status: 0, type: 'opaqueredirect', json: async () => ({}) };
const UNAUTH = { ok: false, status: 401, json: async () => ({}) };
const ENDED = [
  ['an opaque redirect', REDIRECT],
  ['a 401', UNAUTH],
] as const;

beforeEach(() => {
  resetChatState();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/chat/q-1';
});

describe('a refresh answered by an ended sign-in', () => {
  for (const [name, answer] of ENDED) {
    for (const draft of ['my draft', '']) {
      it(`after ${name}, Retry reloads, and the Copy help shows only with a draft (${draft ? 'draft' : 'no draft'})`, async () => {
        let bad = false;
        const reload = vi.fn();
        const handle = await load(async (url: string) => (url === '/api/state' && bad ? (answer as any) : ok(url === '/api/state' ? st : {})), reload);
        if (draft) type(app().querySelector('textarea')!, draft);
        bad = true;
        await handle.refresh();
        expect(app().textContent).toContain("Couldn't refresh just now");
        expect(app().querySelector('.copy-help') === null).toBe(draft === '');
        (app().querySelector('.notice button') as HTMLButtonElement).click();
        expect(reload).toHaveBeenCalledTimes(1);
      });
    }
  }

  it('a 503 and a thrown fetch still re-run the refresh, with no reload', async () => {
    for (const bad of [{ ok: false, status: 503, json: async () => ({}) }, 'throw'] as const) {
      document.body.replaceChildren(h('main', null));
      document.body.firstElementChild!.id = 'app';
      let on = false;
      const reload = vi.fn();
      const handle = await load(async (url: string) => {
        if (url === '/api/state' && on) {
          if (bad === 'throw') throw new TypeError('network');
          return bad as any;
        }
        return ok(url === '/api/state' ? st : {});
      }, reload);
      on = true;
      await handle.refresh();
      on = false;
      (app().querySelector('.notice button') as HTMLButtonElement).click();
      await tick();
      await tick();
      expect(reload).not.toHaveBeenCalled();
    }
  });
});

describe('a write answered by an ended sign-in', () => {
  for (const [name, answer] of ENDED) {
    it(`gives reason refused for send, hold and lift after ${name}`, async () => {
      const act = makeActions(async () => answer as any, async () => {});
      expect(await act.send('q-1', 'x')).toEqual({ ok: false, reason: 'refused' });
      expect(await act.hold('q-1')).toEqual({ ok: false, reason: 'refused' });
      expect(await act.lift('q-1')).toEqual({ ok: false, reason: 'refused' });
    });

    it(`draws the refused line and the sign-in help for a send after ${name}`, async () => {
      await load(async (url: string, init: any) => (init?.method === 'POST' && url.startsWith('/api/chat/') ? (answer as any) : ok(url === '/api/state' ? st : {})));
      type(app().querySelector('textarea')!, 'draft one');
      (app().querySelector('button.send') as HTMLButtonElement).click();
      await tick();
      expect(app().querySelector('.write-failed')!.textContent).toContain('turned it away');
      expect(app().querySelector('.copy-help')).not.toBeNull();
      expect((app().querySelector('textarea') as HTMLTextAreaElement).value).toBe('draft one');
    });
  }

  it('a 500 and a thrown fetch are still reason failed', async () => {
    expect(await makeActions(async () => ({ ok: false, status: 500, json: async () => ({}) }), async () => {}).send('q-1', 'x')).toEqual({ ok: false, reason: 'failed' });
    expect(await makeActions(async () => { throw new TypeError('network'); }, async () => {}).send('q-1', 'x')).toEqual({ ok: false, reason: 'failed' });
  });
});

describe('every fetch the page makes', () => {
  it('sends redirect manual with the refresh, the visit, hold, lift and send', async () => {
    const calls: Array<{ url: string; init: any }> = [];
    const fetcher = async (url: string, init: any) => {
      calls.push({ url, init });
      return url === '/api/state' ? ok(st) : { ok: true, status: 204, json: async () => ({}) };
    };
    await load(fetcher as any);
    await tick();
    const act = makeActions(fetcher as any, async () => {});
    await act.send('q-1', 'x');
    await act.hold('q-1');
    await act.lift('q-1');
    expect(calls.map((c) => c.url)).toEqual(expect.arrayContaining(['/api/state', '/api/visit', '/api/chat/q-1', '/api/holds/q-1']));
    expect(calls.length).toBeGreaterThanOrEqual(5);
    for (const c of calls) {
      expect(c.init.redirect).toBe('manual');
      expect(c.init.credentials).toBe('same-origin');
    }
  });
});
