// @vitest-environment happy-dom
import { h } from '../public/app/h.js';
import { chatOn } from '../public/app/model.js';
import { route, load } from '../public/app/router.js';
import { readFileSync } from 'node:fs';

describe('h', () => {
  it.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    ' javascript:alert(1)',
    'https://x.example.test',
    '//x.example.test',
    '/x',
    'data:text/html,x',
    '',
  ])('refuses the href %j', (href) => {
    expect(() => h('a', { href })).toThrow();
  });
  it.each(['src', 'srcdoc', 'action', 'formaction', 'data', 'id', 'HREF', 'style', 'onclick', 'onerror', 'onload', 'ONCLICK', 'target', 'rel'])(
    'refuses the attribute %s',
    (name) => {
      expect(() => h('a', { [name]: '#x' })).toThrow();
    },
  );
  it.each(['script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'form', 'img', 'svg', 'template', 'SCRIPT'])(
    'refuses the tag %s',
    (tag) => {
      expect(() => h(tag, null)).toThrow();
    },
  );
  it.each(['a', 'article', 'button', 'div', 'h1', 'h2', 'h3', 'header', 'li', 'ol', 'p', 'section', 'span'])('allows the tag %s', (tag) => {
    expect(h(tag, null).tagName.toLowerCase()).toBe(tag);
  });
  it('allows hash hrefs, aria and data', () => {
    const a = h('a', { href: '#/list', 'aria-label': 'x', 'data-k': 'v', role: 'link' });
    expect(a.getAttribute('href')).toBe('#/list');
    expect(a.getAttribute('aria-label')).toBe('x');
    expect(a.getAttribute('data-k')).toBe('v');
  });
  it('disabled is set only for true', () => {
    expect(h('button', { disabled: true }).hasAttribute('disabled')).toBe(true);
    expect(h('button', { disabled: false }).hasAttribute('disabled')).toBe(false);
    expect(() => h('button', { disabled: 0 as any })).toThrow();
    expect(() => h('button', { disabled: 'false' as any })).toThrow();
  });
  it('draws strings as text', () => {
    const p = h('p', {}, '<b>x</b>');
    expect(p.textContent).toBe('<b>x</b>');
    expect(p.children.length).toBe(0);
  });
  it('draws numbers as text and takes nodes', () => {
    const p = h('p', {}, 3, h('span', null, 'a'), null, false);
    expect(p.textContent).toBe('3a');
    expect(p.children.length).toBe(1);
  });
  it('throws a clear error for an object or array child', () => {
    expect(() => h('p', {}, { a: 1 } as any)).toThrow(/child/);
    expect(() => h('p', {}, ['x'] as any)).toThrow(/child/);
    expect(() => h('p', {}, true as any)).toThrow(/child/);
  });
});

describe('route', () => {
  it.each([
    ['#/', 'home', null],
    ['', 'home', null],
    ['#/run', 'run', null],
    ['#/run/g1', 'run', 'g1'],
    ['#/list', 'list', null],
    ['#/item/i-1', 'item', 'i-1'],
    ['#/group/g1', 'group', 'g1'],
    ['#/decided', 'decided', null],
    ['#/tokens', 'tokens', null],
    ['#/nonsense', 'home', null],
  ])('%s', (hash, screen, arg) => {
    expect(route(hash)).toEqual({ screen, arg });
  });
});

describe('load', () => {
  beforeEach(() => {
    document.body.replaceChildren(h('main', { 'data-x': '1' }));
    document.body.firstElementChild!.id = 'app';
  });
  it('shows the calm card on a 403', async () => {
    const calls: string[] = [];
    await load(async (url) => {
      calls.push(url);
      return { ok: false, status: 403, json: async () => ({}) };
    });
    expect(document.getElementById('app')!.textContent).toContain("Can't reach the dashboard right now.");
    expect(document.querySelector('button')!.textContent).toBe('Retry');
    expect(calls).toEqual(['/api/state']);
  });
  it('shows the card when fetch throws', async () => {
    await load(async () => {
      throw new Error('offline');
    });
    expect(document.getElementById('app')!.textContent).toContain("Can't reach");
  });
  it('fetches the state with credentials, then posts the visit', async () => {
    const calls: [string, any][] = [];
    await load(async (url, init) => {
      calls.push([url, init]);
      return { ok: true, status: 200, json: async () => ({ display: null }) };
    });
    expect(calls[0][0]).toBe('/api/state');
    expect(calls[0][1].credentials).toBe('same-origin');
    expect(calls[1][0]).toBe('/api/visit');
    expect(calls[1][1].method).toBe('POST');
    expect(calls[1][1].headers['Content-Type']).toBe('application/json');
    expect(calls[1][1].body).toBe('{}');
  });
  it('Retry reloads the whole page', async () => {
    const reload = vi.fn();
    await load(async () => ({ ok: false, status: 403, json: async () => ({}) }), reload);
    document.querySelector('button')!.click();
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it('shows the calm card, not a blank page, when drawing throws', async () => {
    await load(async () => ({ ok: true, status: 200, json: async () => ({ display: { items: 5, groups: 5 } }) }));
    expect(document.getElementById('app')!.textContent).toContain("Can't reach the dashboard right now.");
  });
  it('keeps the previousVisit of the first successful GET, GET before POST, whatever a refetch says', async () => {
    const calls: string[] = [];
    let n = 0;
    const handle = await load(async (url) => {
      calls.push(url);
      if (url === '/api/visit') return { ok: true, status: 200, json: async () => ({}) };
      n += 1;
      return { ok: true, status: 200, json: async () => ({ display: null, previousVisit: n === 1 ? '2026-12-01T08:00:00Z' : '2026-12-02T08:00:00Z' }) };
    });
    expect(calls).toEqual(['/api/state', '/api/visit']);
    expect(handle.state()!.previousVisit).toBe('2026-12-01T08:00:00Z');
    await handle.refresh();
    expect(calls).toEqual(['/api/state', '/api/visit', '/api/state']);
    expect(handle.state()!.previousVisit).toBe('2026-12-01T08:00:00Z');
  });
  it('keeps a null previousVisit from the first GET too', async () => {
    let n = 0;
    const handle = await load(async (url) => {
      if (url === '/api/visit') return { ok: true, status: 200, json: async () => ({}) };
      n += 1;
      return { ok: true, status: 200, json: async () => ({ display: null, previousVisit: n === 1 ? null : '2026-12-02T08:00:00Z' }) };
    });
    await handle.refresh();
    expect(handle.state()!.previousVisit).toBeNull();
  });
});

describe('a failed refresh after a good load', () => {
  beforeEach(() => {
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    location.hash = '#/';
  });
  const good = { me: { label: 'Me', owner: true }, chat: false, display: null, receivedAt: null, holds: [], previousVisit: null, chats: {} };
  for (const [name, bad] of [
    ['a fetch error', () => { throw new Error('offline'); }],
    ['a non-200', () => ({ ok: false, status: 503, json: async () => ({}) })],
  ] as const) {
    it(`keeps the last good screen and adds one line on ${name}`, async () => {
      let fail = false;
      const reload = vi.fn();
      const handle = await load(async (url) => {
        if (url === '/api/visit') return { ok: true, status: 200, json: async () => ({}) };
        if (fail) return bad();
        return { ok: true, status: 200, json: async () => good };
      }, reload);
      expect(document.querySelector('[data-screen="home"]')).not.toBeNull();
      fail = true;
      await handle.refresh();
      const app = document.getElementById('app')!;
      expect(app.querySelector('[data-screen="home"]')).not.toBeNull();
      expect(app.textContent).toContain("Couldn't refresh just now");
      expect(app.textContent).not.toContain("Can't reach");
      expect(handle.state()).not.toBeNull();
      fail = false;
      app.querySelector('button')!.click();
      expect(reload).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(app.textContent).not.toContain("Couldn't refresh"));
      await handle.refresh();
      expect(app.textContent).not.toContain("Couldn't refresh");
      expect(app.querySelector('[data-screen="home"]')).not.toBeNull();
    });
  }
});

describe('index.html', () => {
  it('fetches the manifest with credentials, so Access lets it through', () => {
    const html = readFileSync('site/public/index.html', 'utf8');
    expect(html).toMatch(/<link rel="manifest"[^>]*crossorigin="use-credentials"/);
  });
});

describe('chat and decided routes, the textarea, chatOn', () => {
  it('routes chat and decided', () => {
    expect(route('#/chat/q-1')).toEqual({ screen: 'chat', arg: 'q-1' });
    expect(route('#/decided/d-1')).toEqual({ screen: 'decided-item', arg: 'd-1' });
    expect(route('#/chat/%E0%A4%A').arg).toBeNull();
  });
  it('allows textarea with placeholder and rows, and still refuses form and input', () => {
    const t = h('textarea', { placeholder: 'Message', rows: 1, 'aria-label': 'Message' }, 'draft') as HTMLTextAreaElement;
    expect(t.value).toBe('draft');
    expect(t.getAttribute('rows')).toBe('1');
    expect(() => h('form', null)).toThrow();
    expect(() => h('input', null)).toThrow();
  });
  it('chatOn is true only for chat true and owner true', () => {
    const base: any = { me: { label: 'Me', owner: true }, chat: true };
    expect(chatOn(base)).toBe(true);
    expect(chatOn({ ...base, chat: false })).toBe(false);
    expect(chatOn({ ...base, me: { label: 'Me', owner: false } })).toBe(false);
  });
});
