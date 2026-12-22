// @vitest-environment happy-dom
// The list page: the ids from GET /api/projects as links, and nothing else.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { showProjects } from '../public/app/list.js';

const FAILED = 'Projects could not be shown.';
type Call = { url: string; init: RequestInit | undefined };
let calls: Call[];
let root: HTMLElement;

const reply = (status: number, body: unknown) => async (url: string, init?: RequestInit) => {
  calls.push({ url, init });
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
};
const links = () => [...root.querySelectorAll('a')];

beforeEach(() => {
  calls = [];
  document.body.replaceChildren();
  root = document.createElement('main');
  root.id = 'app';
  document.body.appendChild(root);
});

describe('the list page', () => {
  it('lists the ids as links', async () => {
    await showProjects(root, reply(200, { projects: ['alpha', 'beta'] }));
    expect(links().map((a) => a.getAttribute('href'))).toEqual(['/p/alpha/', '/p/beta/']);
    expect(links().map((a) => a.textContent)).toEqual(['alpha', 'beta']);
    expect(root.querySelector('h1')?.textContent).toBe('Projects');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/projects');
    expect(calls[0].init).toEqual({ credentials: 'same-origin', redirect: 'manual' });
  });

  it('one project is still a list', async () => {
    const before = location.href;
    await showProjects(root, reply(200, { projects: ['alpha'] }));
    expect(links().map((a) => a.getAttribute('href'))).toEqual(['/p/alpha/']);
    expect(location.href).toBe(before);
  });

  it('an empty list says so', async () => {
    await showProjects(root, reply(200, { projects: [] }));
    expect(links()).toHaveLength(0);
    expect(root.textContent).toContain('No projects.');
    expect(root.textContent).not.toContain(FAILED);
  });

  it('a refusal shows one line', async () => {
    const cases: Array<[string, (u: string, i?: RequestInit) => Promise<Response>]> = [
      ['403 text', reply(403, 'Forbidden')],
      ['401 refused', reply(401, { refused: 'locked' })],
      ['a thrown fetch', async () => { throw new Error('offline'); }],
      ['a capital id', reply(200, { projects: ['Alpha'] })],
      ['a dotted id', reply(200, { projects: ['a.b'] })],
      ['extra keys', reply(200, { projects: ['alpha'], extra: 1 })],
      ['no projects key', reply(200, {})],
      ['not an array', reply(200, { projects: 'alpha' })],
    ];
    for (const [name, fetcher] of cases) {
      root.replaceChildren();
      await showProjects(root, fetcher);
      expect(links(), name).toHaveLength(0);
      expect(root.textContent, name).toContain(FAILED);
      expect(root.textContent, name).not.toContain('alpha');
    }
  });

  it('an id is text, never markup', async () => {
    await showProjects(root, reply(200, { projects: ['<b>x</b>', '<img src=x>'] }));
    expect(root.querySelector('b, img')).toBeNull();
    expect(links()).toHaveLength(0);
    expect(root.textContent).toContain(FAILED);
  });

  it('an id that does not match is not shown, and no href leaves /p/<id>/', async () => {
    await showProjects(root, reply(200, { projects: ['../x', 'A', '<b>', 'alpha'] }));
    expect(links().map((a) => a.getAttribute('href'))).toEqual(['/p/alpha/']);
    expect(links().map((a) => a.textContent)).toEqual(['alpha']);
    expect(root.querySelector('b')).toBeNull();
    for (const el of root.querySelectorAll('[href]')) expect(el.getAttribute('href')).toMatch(/^\/p\/[a-z0-9-]{1,20}\/$/);
  });

  it('the page holds no inline script or style', () => {
    const html = readFileSync(join(__dirname, '..', 'public', 'list', 'index.html'), 'utf8');
    for (const m of html.matchAll(/<script\b([^>]*)>/gi)) expect(m[1]).toMatch(/\bsrc=/);
    expect(html).not.toMatch(/<script\b(?![^>]*\bsrc=)/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/<style\b/i);
    expect(html).toContain('<script type="module" src="/app/list.js"></script>');
    expect(html).toContain('<title>Dashboard</title>');
  });
});
