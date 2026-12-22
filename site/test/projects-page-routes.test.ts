import { describe, expect, it } from 'vitest';
import { withHeaders } from '../src/headers.ts';
import { MAC_KEY_ID, projectsWorld } from './projects-world.ts';
import type { Who } from './projects-world.ts';

const NOT_FOUND = { status: 404, type: 'application/json', text: JSON.stringify({ error: 'Not found' }) };

async function shape(r: Response) {
  return {
    status: r.status,
    body: await r.text(),
    headers: [...r.headers.entries()].map(([k, v]) => `${k}: ${v}`).sort(),
  };
}

const FORBIDDEN = () => shape(withHeaders(new Response('Forbidden', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })));

async function reply(r: Response) {
  return { status: r.status, type: r.headers.get('Content-Type'), text: await r.text() };
}

describe('the pages in the list form', () => {
  it('the list page is served at the root', async () => {
    const w = await projectsWorld();
    const before = w.calls();
    const res = await w.call('owner', 'GET', '/');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('page');
    expect(w.assetPaths).toEqual(['/list/']);
    expect(w.calls()).toBe(before);
  });

  it('the root is still refused to a non-reader', async () => {
    const w = await projectsWorld();
    for (const who of ['none', 'alphaMac'] as const) expect(await shape(await w.call(who, 'GET', '/')), who).toEqual(await FORBIDDEN());
    expect(w.assetPaths).toEqual([]);
  });

  it("a project's page is served to its readers", async () => {
    const w = await projectsWorld();
    const before = w.calls();
    const asked: [Who, string][] = [
      ['owner', '/p/alpha/'],
      ['owner', '/p/beta/'],
      ['sam', '/p/alpha/'],
    ];
    for (const [who, path] of asked) {
      w.assetPaths.length = 0;
      const res = await w.call(who, 'GET', path);
      expect(res.status, `${who} ${path}`).toBe(200);
      expect(await res.text(), `${who} ${path}`).toBe('page');
      expect(w.assetPaths, `${who} ${path}`).toEqual(['/']);
    }
    expect(w.calls()).toBe(before);
  });

  it("a project's page is refused like an unknown one", async () => {
    const w = await projectsWorld();
    const before = w.calls();
    const want = await FORBIDDEN();
    expect(want.headers.length).toBeGreaterThan(5);
    const asked: [Who, string][] = [
      ['sam', '/p/beta/'],
      ['alphaMac', '/p/alpha/'],
      ['none', '/p/alpha/'],
      ['owner', '/p/gamma/'],
    ];
    for (const [who, path] of asked) expect(await shape(await w.call(who, 'GET', path)), `${who} ${path}`).toEqual(want);
    expect(w.assetPaths).toEqual([]);
    expect(w.calls()).toBe(before);
  });

  it('near misses are not a project', async () => {
    const w = await projectsWorld();
    const before = w.calls();
    for (const path of ['/p/alpha', '/p/alpha/x', '/p/Alpha/', '/p/al%70ha/', '/p//']) {
      w.assetPaths.length = 0;
      await w.call('owner', 'GET', path);
      expect(w.assetPaths, path).toEqual([new URL(path, 'https://site.example.test').pathname]);
    }
    expect(w.calls()).toBe(before);
  });

  it('one project still gets the list', async () => {
    const entry = { id: 'alpha', readers: ['owner'], macKeyId: MAC_KEY_ID.alpha };
    const w = await projectsWorld({ env: { PROJECTS: JSON.stringify([entry]) } });
    const before = w.calls();
    const res = await w.call('owner', 'GET', '/');
    expect(res.status).toBe(200);
    expect(w.assetPaths).toEqual(['/list/']);
    expect(w.calls()).toBe(before);
  });

  it("a request that is not a GET to a project's page gets today's origin and type handling, then not found", async () => {
    const w = await projectsWorld();
    const before = w.calls();
    expect(await reply(await w.call('owner', 'POST', '/p/alpha/'))).toEqual(NOT_FOUND);
    const refusedOrigin = { status: 403, type: 'application/json', text: JSON.stringify({ refused: 'origin' }) };
    const refusedType = { status: 403, type: 'application/json', text: JSON.stringify({ refused: 'type' }) };
    expect(await reply(await w.callWith('owner', 'POST', '/p/alpha/', '{}', { Origin: 'https://other.example.test' }))).toEqual(refusedOrigin);
    expect(await reply(await w.callWith('owner', 'POST', '/p/alpha/', '{}', { 'Content-Type': 'text/plain' }))).toEqual(refusedType);
    expect(await shape(await w.call('none', 'POST', '/p/alpha/'))).toEqual(await FORBIDDEN());
    expect(w.assetPaths).toEqual([]);
    expect(w.calls()).toBe(before);
  });
});

describe('the single form', () => {
  it('blocks the list page', async () => {
    const w = await projectsWorld({ env: { PROJECTS: undefined, PROJECT: 'alpha' } });
    for (const path of ['/list', '/list/', '/list/index.html']) {
      expect(await reply(await w.call('owner', 'GET', path)), path).toEqual(NOT_FOUND);
    }
    expect(await shape(await w.call('none', 'GET', '/list/')), 'none').toEqual(await FORBIDDEN());
    expect(w.assetPaths).toEqual([]);
  });

  it('blocks the list page however the path is written', async () => {
    const w = await projectsWorld({ env: { PROJECTS: undefined, PROJECT: 'alpha' } });
    for (const path of ['/%6cist/', '/%6Cist', '/list%2Findex.html', '/%6cist/index.html', '/l%69st/', '/list/%zz', '/list/index.html%']) {
      expect(await reply(await w.call('owner', 'GET', path)), path).toEqual(NOT_FOUND);
    }
    expect(await shape(await w.call('none', 'GET', '/%6cist/')), 'none').toEqual(await FORBIDDEN());
    expect(w.assetPaths).toEqual([]);
    // A path that does not decode, and one that only looks like the list, still go to the assets as they did.
    for (const path of ['/%zz', '/listing', '/lists/']) {
      w.assetPaths.length = 0;
      expect((await w.call('owner', 'GET', path)).status, path).toBe(200);
      expect(w.assetPaths, path).toEqual([path]);
    }
  });

  it('serves the page at the root in the single form', async () => {
    const w = await projectsWorld({ env: { PROJECTS: undefined, PROJECT: 'alpha' } });
    const page = await w.call('owner', 'GET', '/');
    expect(page.status).toBe(200);
    expect(w.assetPaths).toEqual(['/']);
  });
});
