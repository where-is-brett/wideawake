// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { h } from '../public/app/h.js';
import { exampleDisplay } from '../../format/example-display.ts';
import { resetChatState } from '../public/app/view-chat.js';
import { load } from '../public/app/router.js';

const GONE_LINE = 'This decision is no longer waiting, so your message was not sent. Copy it if you want to keep it.';
const SIGNIN_LINE = 'Your sign-in has ended, so this message was not sent. Copy it before you reload.';
const without = { ...exampleDisplay, items: exampleDisplay.items.filter((i: { id: string }) => i.id !== 'q-1') };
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

describe('a chat whose decision has left the display', () => {
  it('keeps his text, says it was not sent, and offers Copy, after a 404 send and a refresh without the item', async () => {
    let display: unknown = exampleDisplay;
    const handle = await load(async (url, init: any) => {
      if (init?.method === 'POST' && url.startsWith('/api/chat/')) {
        display = without;
        return { ok: false, status: 404, json: async () => ({}) };
      }
      return ok(url === '/api/state' ? st(display) : {});
    });
    type(app().querySelector('textarea')!, 'my long steer');
    (app().querySelector('button.send') as HTMLButtonElement).click();
    await tick();
    await tick();
    await tick();
    expect(handle.state()).not.toBeNull();
    expect(app().textContent).not.toContain('Nothing here.');
    expect(app().textContent).toContain(GONE_LINE);
    expect(app().querySelector('.kept-text')!.textContent).toBe('my long steer');
    expect(app().querySelector('textarea')).toBeNull();
    expect(app().querySelector('button.copy-draft')).not.toBeNull();
    expect(app().querySelector('a[href="#/"]')).not.toBeNull();
  });

  it('keeps it too when a plain refresh drops the item while he types', async () => {
    let display: unknown = exampleDisplay;
    const handle = await load(async (url) => ok(url === '/api/state' ? st(display) : {}));
    type(app().querySelector('textarea')!, 'half written');
    display = without;
    await handle.refresh();
    expect(app().textContent).toContain(GONE_LINE);
    expect(app().querySelector('.kept-text')!.textContent).toBe('half written');
  });

  it('still says Nothing here. when nothing is kept', async () => {
    await load(async (url) => ok(url === '/api/state' ? st(without) : {}));
    expect(app().textContent).toContain('Nothing here.');
    expect(app().querySelector('.kept-text')).toBeNull();
  });
});

describe('copying before a reload', () => {
  const failing = (status: number) => async (url: string, init: any) => {
    if (init?.method === 'POST' && url.startsWith('/api/chat/')) return { ok: false, status, json: async () => ({}) };
    return ok(url === '/api/state' ? st(exampleDisplay) : {});
  };
  const sendFailing = async (status: number, textIn: string) => {
    await load(failing(status));
    type(app().querySelector('textarea')!, textIn);
    (app().querySelector('button.send') as HTMLButtonElement).click();
    await tick();
  };
  const setClipboard = (writeText: (t: string) => Promise<void>) =>
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

  it('adds the sign-in line and Copy under the refused (403) send line, keeping the pinned line', async () => {
    await sendFailing(403, 'draft one');
    expect(app().querySelector('.write-failed')).not.toBeNull();
    expect(app().querySelector('.copy-help p')!.textContent).toBe(SIGNIN_LINE);
    expect(app().querySelector('.copy-help button.copy-draft')).not.toBeNull();
  });

  it('leaves the pinned line alone under a send that failed for another reason', async () => {
    await sendFailing(500, 'draft one');
    expect(app().querySelector('.write-failed')).not.toBeNull();
    expect(app().querySelector('.copy-help')).toBeNull();
  });

  it('leaves the pinned line alone under a send that timed out or had a network error', async () => {
    await load(async (url, init: any) => {
      if (init?.method === 'POST') throw new Error('offline');
      return ok(url === '/api/state' ? st(exampleDisplay) : {});
    });
    type(app().querySelector('textarea')!, 'draft one');
    (app().querySelector('button.send') as HTMLButtonElement).click();
    await tick();
    expect(app().querySelector('.write-failed')).not.toBeNull();
    expect(app().querySelector('.copy-help')).toBeNull();
  });

  it('draws no Copy help for a failure that does not ask for a reload', async () => {
    await sendFailing(422, 'draft one');
    expect(app().querySelector('.write-failed')).not.toBeNull();
    expect(app().querySelector('.copy-help')).toBeNull();
  });

  it('copies the current draft with the clipboard', async () => {
    const writeText = vi.fn(async () => {});
    setClipboard(writeText);
    await sendFailing(403, 'copy me');
    (app().querySelector('button.copy-draft') as HTMLButtonElement).click();
    await tick();
    expect(writeText).toHaveBeenCalledWith('copy me');
  });

  it('selects the text and says Select and copy it when the clipboard fails', async () => {
    setClipboard(async () => {
      throw new Error('denied');
    });
    await sendFailing(403, 'copy me');
    (app().querySelector('button.copy-draft') as HTMLButtonElement).click();
    await tick();
    expect(app().querySelector('.copy-help')!.textContent).toContain('Select and copy it');
    const field = app().querySelector('textarea') as HTMLTextAreaElement;
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe('copy me'.length);
  });

  it('adds the same help to the refresh notice when a draft exists', async () => {
    let fail = false;
    const handle = await load(async (url) => {
      if (fail && url === '/api/state') return { ok: false, status: 403, json: async () => ({}) };
      return ok(url === '/api/state' ? st(exampleDisplay) : {});
    });
    type(app().querySelector('textarea')!, 'typed before');
    fail = true;
    await handle.refresh();
    expect(app().querySelector('.notice .copy-help p')!.textContent).toBe(SIGNIN_LINE);
    expect(app().querySelector('.notice button.copy-draft')).not.toBeNull();
  });

  it('draws no Copy help on the refresh notice without a draft', async () => {
    let fail = false;
    const handle = await load(async (url) => {
      if (fail && url === '/api/state') return { ok: false, status: 403, json: async () => ({}) };
      return ok(url === '/api/state' ? st(exampleDisplay) : {});
    });
    fail = true;
    await handle.refresh();
    expect(app().querySelector('.notice')).not.toBeNull();
    expect(app().querySelector('.copy-help')).toBeNull();
  });
});

describe('page shell and bottom room', () => {
  it('switches off phone, email and address detection', () => {
    const html = readFileSync(process.cwd() + '/site/public/index.html', 'utf8');
    expect(html).toMatch(/<meta name="format-detection" content="telephone=no, email=no, address=no">/);
  });
});

describe('bottom room under the fixed bars', () => {
  const css = readFileSync(process.cwd() + '/site/public/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(',').map((s) => s.trim()), body: m[2]! }));
  const padding = (sel: string) => {
    const found = rules.filter((r) => r.selectors.includes(sel)).map((r) => /padding-bottom:\s*([^;]+)/.exec(r.body)?.[1]).filter(Boolean);
    return found[0]!;
  };
  const px = (v: string) => [...v.matchAll(/(\d+(?:\.\d+)?)px/g)].reduce((n, m) => n + Number(m[1]), 0);
  it('pads the item sheet body by no guess at the bar: the bar is in its column', () => {
    expect(padding('.sheet:not(.chat) .sheet-body')).toBe('20px');
    expect(css).not.toMatch(/\.sheet-body\s*\{[^}]*calc\(215px/);
  });
  it('pads the run by no guess at the bar: the bar is in its flow', () => {
    expect(css).not.toMatch(/\.run\s*\{[^}]*calc\(199px/);
  });
  it('has no earlier desktop composer rule left to be overridden', () => {
    expect(css.match(/\.composer\s*\{[^}]*position:\s*static/g)?.length).toBe(1);
  });
});

describe('the refresh notice help only where it is true', () => {
  const failRefresh = async (status: number | 'network') => {
    let fail = false;
    const handle = await load(async (url) => {
      if (fail && url === '/api/state') {
        if (status === 'network') throw new Error('offline');
        return { ok: false, status, json: async () => ({}) };
      }
      return ok(url === '/api/state' ? st(exampleDisplay) : {});
    });
    type(app().querySelector('textarea')!, 'typed before');
    fail = true;
    await handle.refresh();
  };
  it('shows no sign-in help when the refresh failed for another reason, even with a draft', async () => {
    for (const status of [503, 'network'] as const) {
      document.body.replaceChildren(h('main', null));
      document.body.firstElementChild!.id = 'app';
      await failRefresh(status);
      expect(app().querySelector('.notice')).not.toBeNull();
      expect(app().querySelector('.copy-help')).toBeNull();
    }
  });
  it('wraps the notice so the Copy help sits on its own line', () => {
    const css = readFileSync(process.cwd() + '/site/public/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(',').map((x) => x.trim()), body: m[2]! }));
    const body = (sel: string) => rules.filter((r) => r.selectors.includes(sel)).map((r) => r.body).join(';');
    expect(body('.notice')).toMatch(/flex-wrap:\s*wrap/);
    expect(body('.notice .copy-help')).toMatch(/flex:\s*1 1 100%/);
  });
});
