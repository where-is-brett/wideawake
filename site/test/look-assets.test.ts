// What the assets are asked for while a look is on: the start pages in place of today's two, and nothing else moved.
// Made-up values only.
import { describe, expect, it } from 'vitest';
import type { KeySource } from '../src/access.ts';
import { lookAssets } from '../src/look-assets.ts';
import { makeHandler } from '../src/routes.ts';
import { d1Store } from '../src/store.ts';
import { HOST, idOf, makeChains } from './answer-chains.ts';
import { answersD1 } from './answers-d1.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, TEAM, makeTeam } from './tokens.ts';

const ORIGIN = `https://${HOST}`;
const NOT_FOUND = { error: 'Not found' };

/** Assets that keep every request they are given. `fetch` is a method that needs its own `this`. */
function recording() {
  return {
    seen: [] as Request[],
    answer: new Response('page', { headers: { 'Content-Type': 'text/html' } }),
    async fetch(req: Request): Promise<Response> {
      this.seen.push(req);
      return this.answer.clone();
    },
  };
}

const OFF: [string, Record<string, unknown>][] = [
  ['missing', {}],
  ['off', { LOOK: 'off' }],
];
const BOTH: [string, Record<string, unknown>][] = [...OFF, ['on', { LOOK: 'on' }]];

/** `/look.html` too: the host would answer it with a redirect to `/look/`. */
const REFUSED = ['/look', '/look/', '/look/index.html', '/look/list/', '/%6Cook/', '//look/', '///look', '/%2Flook/', '/look%2Flist/', '/look.html', '/look%2Ehtml'];
const HANDED_ON = [
  '/lookout.js',
  '/look-alike/',
  '/%E0%A4%A',
  '/app/look/start.js',
  '/app.css',
  '/app/main.js',
  '/index.html',
  '/list',
  '/list/index.html',
  '//',
  '/p/alpha/',
];
/** Each start page of today, as written and encoded, and the page of the look that stands in for it. */
const SWAPPED: [string, string][] = [
  ['/', '/look/'],
  ['/list/', '/look/list/'],
  ['/%6Cist/', '/look/list/'],
];

describe('lookAssets: the look pages themselves are never asked for', () => {
  for (const [name, env] of BOTH) {
    for (const path of REFUSED) {
      it(`LOOK ${name}: ${path} is not found and the assets are not asked`, async () => {
        const inner = recording();
        const res = await lookAssets(inner, env).fetch(new Request(ORIGIN + path));
        expect(res.status).toBe(404);
        expect(res.headers.get('Content-Type')).toBe('application/json');
        expect(await res.json()).toEqual(NOT_FOUND);
        expect(inner.seen).toEqual([]);
      });
    }
  }
});

describe('lookAssets: off, the request is handed on as it is', () => {
  for (const [name, env] of OFF) {
    for (const path of [...SWAPPED.map(([p]) => p), ...HANDED_ON]) {
      it(`LOOK ${name}: ${path}`, async () => {
        const inner = recording();
        const req = new Request(ORIGIN + path);
        const res = await lookAssets(inner, env).fetch(req);
        expect(await res.text()).toBe('page');
        expect(inner.seen.length).toBe(1);
        expect(inner.seen[0]).toBe(req);
      });
    }
  }
});

describe('lookAssets: on', () => {
  for (const [path, served] of SWAPPED) {
    it(`${path} asks for ${served}, as a GET with the request's headers`, async () => {
      const inner = recording();
      // A HEAD, so that the method is seen to be set and not carried over.
      const req = new Request(ORIGIN + path, { method: 'HEAD', headers: { 'If-None-Match': '"made-up"', 'X-Made-Up': 'kept' } });
      const res = await lookAssets(inner, { LOOK: 'on' }).fetch(req);
      expect(await res.text()).toBe('page');
      expect(inner.seen.length).toBe(1);
      const asked = inner.seen[0]!;
      expect(new URL(asked.url).origin).toBe(ORIGIN);
      expect(new URL(asked.url).pathname).toBe(served);
      expect(asked.method).toBe('GET');
      expect([...asked.headers]).toEqual([...req.headers]);
    });
  }

  for (const path of HANDED_ON) {
    it(`${path} is handed on as it is`, async () => {
      const inner = recording();
      const req = new Request(ORIGIN + path);
      await lookAssets(inner, { LOOK: 'on' }).fetch(req);
      expect(inner.seen.length).toBe(1);
      expect(inner.seen[0]).toBe(req);
    });
  }

  it('reads the assets only when a request comes', () => {
    // @ts-expect-error A Worker may be built without any assets, whatever the type says.
    const wrapped = lookAssets(undefined, { LOOK: 'on' });
    expect(typeof wrapped.fetch).toBe('function');
  });
});

const team = makeTeam();

/** The Worker's handler in one of its two site forms, its assets wrapped or not, over made-up settings. */
async function site(form: 'single' | 'list', look: Record<string, unknown>, wrap: boolean) {
  const tm = await team;
  const t = answersD1();
  const chains = await makeChains();
  const inner = recording();
  const env: Record<string, unknown> = {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD_SITE: AUD_SITE,
    ACCESS_AUD_MAC: AUD_MAC,
    READERS: 'owner=owner@example.test',
    MAC_ROUTES: 'on',
    CHAT: 'on',
    SITE_HOST: HOST,
    ANSWERS: 'on',
    ...(form === 'single'
      ? { PROJECT: 'alpha', MAC_KEY_ID: KEY_ID, ANSWER_KEY: chains.answerKeyText() }
      : { PROJECTS: JSON.stringify([{ id: 'alpha', readers: ['owner'], macKeyId: KEY_ID, answerKey: chains.answerKeyText() }]) }),
    ...look,
  };
  const keys: KeySource = { keys: async (_t, kid) => tm.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const handler = makeHandler({
    store: d1Store(t.db),
    keys,
    now: () => Date.parse('2026-12-03T10:05:00Z'),
    newId: () => idOf(2000),
    assets: wrap ? lookAssets(inner, env) : inner,
  });
  const token = await tm.sign({ iss: `https://${TEAM}`, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: 60_000_000_000 });
  const get = (path: string, signedIn = true): Promise<Response> =>
    handler(new Request(ORIGIN + path, signedIn ? { headers: { 'Cf-Access-Jwt-Assertion': token } } : {}), env);
  const asked = (): string[] => inner.seen.map((r) => `${r.method} ${new URL(r.url).pathname}`);
  return { get, asked, inner };
}

const ON = { LOOK: 'on' };
/** Per site form, what each page path asks the assets for while the look is on. */
const REACHES: ['single' | 'list', string, string][] = [
  ['single', '/', '/look/'],
  ['single', '/p/alpha/', '/p/alpha/'],
  ['list', '/', '/look/list/'],
  ['list', '/p/alpha/', '/look/'],
];

describe('through the handler, LOOK on', () => {
  for (const [form, path, served] of REACHES) {
    it(`the ${form} form's ${path} asks for ${served}`, async () => {
      const w = await site(form, ON, true);
      const res = await w.get(path);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('page');
      expect(w.asked()).toEqual([`GET ${served}`]);
    });

    it(`the ${form} form's ${path} answers with the same headers as today's page`, async () => {
      const look = await (await site(form, ON, true)).get(path);
      const today = await (await site(form, {}, false)).get(path);
      expect(today.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
      expect(today.headers.get('Cache-Control')).toBe('no-store, private');
      expect(look.headers.get('Content-Security-Policy')).toBe(today.headers.get('Content-Security-Policy'));
      expect(look.headers.get('Cache-Control')).toBe(today.headers.get('Cache-Control'));
    });
  }

  it("the single form's /list/ is not found and nothing is asked", async () => {
    const w = await site('single', ON, true);
    const res = await w.get('/list/');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(NOT_FOUND);
    expect(w.asked()).toEqual([]);
  });

  for (const form of ['single', 'list'] as const) {
    it(`the ${form} form's /look/ is not found and nothing is asked`, async () => {
      const w = await site(form, ON, true);
      const res = await w.get('/look/');
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(NOT_FOUND);
      expect(w.asked()).toEqual([]);
    });

    it(`the ${form} form refuses a caller who is not signed in, and nothing is asked`, async () => {
      const w = await site(form, ON, true);
      for (const path of ['/', '/p/alpha/', '/list/', '/look/']) {
        const res = await w.get(path, false);
        expect(res.status, path).toBe(403);
        expect(await res.text(), path).toBe('Forbidden');
      }
      expect(w.asked()).toEqual([]);
    });
  }
});
