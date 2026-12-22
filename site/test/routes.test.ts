import { exampleDisplay } from '../../format/example-display.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import type { Display } from '../../format/display.ts';
import { makeHandler } from '../src/routes.ts';
import scheduledWorker from '../src/index.ts';
import { d1Store } from '../src/store.ts';
import type { KeySource } from '../src/access.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';
import { memoryD1 } from './sqlite-d1.ts';

const NOW = 1_800_000_000_000;
const S = NOW / 1000;
const iss = `https://${TEAM}`;
const ORIGIN = 'https://dash.example.test';
const P = 'example-project';
const ITEM = 'q-1';

const baseEnv: Record<string, unknown> = {
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD_SITE: AUD_SITE,
  READERS: 'owner=owner@example.test;sam=sam@example.test',
  MAC_ROUTES: 'on',
  ACCESS_AUD_MAC: AUD_MAC,
  MAC_KEY_ID: KEY_ID,
  CHAT: 'on',
  PROJECT: P,
};

type Who = 'owner' | 'sam' | 'mac' | 'nobody';

/** `locked` builds the handler without the lock's test seam. */
async function setup(env: Record<string, unknown> = baseEnv, seed = true, locked = false) {
  const team = await makeTeam();
  const keys: KeySource = { keys: async (_t, kid) => team.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const db = memoryD1();
  const store = d1Store(db);
  let n = 0;
  let nowMs = NOW;
  const handler = makeHandler({
    store,
    keys,
    now: () => nowMs,
    newId: () => `id-${++n}`,
    assets: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
    ...(locked ? {} : { unlockedForTests: true as const }),
  });
  const tokens: Record<Who, string | null> = {
    owner: await team.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: S + 600 }),
    sam: await team.sign({ iss, aud: [AUD_SITE], sub: 'u2', email: 'sam@example.test', exp: S + 600 }),
    mac: await team.sign({ iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: S + 600 }),
    nobody: null,
  };
  if (seed) {
    const at = new Date(NOW).toISOString();
    const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplay), at);
    if (!prepared.ok) throw new Error(prepared.error);
    await store.replaceDisplay(prepared, at);
  }
  async function call(
    who: Who,
    method: string,
    path: string,
    opts: { body?: unknown; raw?: string; origin?: string | null; type?: string | null; e?: Record<string, unknown> } = {},
  ): Promise<Response> {
    const headers = new Headers();
    const token = tokens[who];
    if (token !== null) headers.set('Cf-Access-Jwt-Assertion', token);
    const hasBody = opts.body !== undefined || opts.raw !== undefined;
    if (method !== 'GET' && opts.origin !== null) headers.set('Origin', opts.origin ?? ORIGIN);
    if (hasBody && opts.type !== null) headers.set('Content-Type', opts.type ?? 'application/json');
    const init: RequestInit = { method, headers };
    if (hasBody) init.body = opts.raw ?? JSON.stringify(opts.body);
    return handler(new Request(ORIGIN + path, init), opts.e ?? env);
  }
  return {
    call,
    db,
    store,
    setNow: (ms: number) => { nowMs = ms; },
  };
}

interface Route {
  name: string;
  method: string;
  path: string;
  body?: unknown;
  caller: 'reader' | 'owner' | 'mac';
  needsChat?: boolean;
  ok: number;
}

const ROUTES: Route[] = [
  { name: 'robots', method: 'GET', path: '/robots.txt', caller: 'reader', ok: 200 },
  { name: 'state', method: 'GET', path: '/api/state', caller: 'reader', ok: 200 },
  { name: 'page', method: 'GET', path: '/', caller: 'reader', ok: 200 },
  { name: 'visit', method: 'POST', path: '/api/visit', caller: 'reader', ok: 204 },
  { name: 'hold set', method: 'PUT', path: `/api/holds/${ITEM}`, caller: 'owner', needsChat: true, ok: 204 },
  { name: 'hold lift', method: 'DELETE', path: `/api/holds/${ITEM}`, caller: 'owner', needsChat: true, ok: 204 },
  { name: 'chat', method: 'POST', path: `/api/chat/${ITEM}`, body: { text: 'hello' }, caller: 'owner', needsChat: true, ok: 201 },
  { name: 'waiting', method: 'GET', path: '/mac/waiting', caller: 'mac', ok: 200 },
  { name: 'messages', method: 'GET', path: '/mac/messages', caller: 'mac', ok: 200 },
  { name: 'receipts', method: 'POST', path: '/mac/receipts', body: { ids: ['x'] }, caller: 'mac', ok: 200 },
  { name: 'display', method: 'PUT', path: '/mac/display', body: exampleDisplay, caller: 'mac', ok: 204 },
  { name: 'reply', method: 'POST', path: '/mac/replies', body: { item: ITEM, text: 'noted' }, caller: 'mac', ok: 201 },
  { name: 'settle', method: 'POST', path: '/mac/settle', body: { item: ITEM }, caller: 'mac', ok: 204 },
];

function expected(r: Route, who: Who, chat: boolean, mac: boolean): number {
  if (r.caller === 'mac') return who === 'mac' && mac ? r.ok : 403;
  if (who === 'mac' || who === 'nobody') return 403;
  if (r.caller === 'owner') {
    if (who !== 'owner') return 403;
    return chat ? r.ok : 404;
  }
  return r.ok;
}

describe('every route, every caller, every setting', () => {
  for (const chat of [true, false]) {
    for (const mac of [true, false]) {
      const e = { ...baseEnv, CHAT: chat ? 'on' : 'off', MAC_ROUTES: mac ? 'on' : 'off' };
      for (const r of ROUTES) {
        for (const who of ['owner', 'sam', 'mac', 'nobody'] as Who[]) {
          // A second reader on a reader's /api route is refused by the lock: run without the seam.
          if (who === 'sam' && r.caller === 'reader' && r.path.startsWith('/api/')) {
            it(`a second reader is refused ${r.name}, chat ${chat ? 'on' : 'off'}, mac ${mac ? 'on' : 'off'}`, async () => {
              const t = await setup(e, true, true);
              const res = await t.call(who, r.method, r.path, { body: r.body });
              expect(res.status).toBe(403);
              expect(await res.json()).toEqual({ refused: 'owner-only' });
            });
            continue;
          }
          it(`${r.name} as ${who}, chat ${chat ? 'on' : 'off'}, mac ${mac ? 'on' : 'off'}`, async () => {
            const t = await setup(e);
            const res = await t.call(who, r.method, r.path, { body: r.body });
            expect(res.status).toBe(expected(r, who, chat, mac));
            if (res.status === 403) expect(await res.text()).toBe('Forbidden');
          });
        }
      }
    }
  }

  it('a second reader is refused every /api route, and gets only the page and robots', async () => {
    const t = await setup(baseEnv, true, true);
    const readers = ROUTES.filter((r) => r.caller === 'reader').map((r) => r.name);
    expect(readers).toEqual(['robots', 'state', 'page', 'visit']);
    for (const r of ROUTES) {
      const res = await t.call('sam', r.method, r.path, { body: r.body });
      if (r.path.startsWith('/api/')) {
        expect(res.status, r.name).toBe(403);
        expect(await res.json(), r.name).toEqual({ refused: 'owner-only' });
      } else {
        expect(res.status === 403, r.name).toBe(r.caller !== 'reader');
      }
    }
  });
});

describe('unknown paths and methods', () => {
  it('give 404 under /api/ and /mac/ for the right caller, 403 for the wrong one', async () => {
    const t = await setup();
    expect((await t.call('owner', 'GET', '/api/nothing')).status).toBe(404);
    expect((await t.call('mac', 'GET', '/mac/nothing')).status).toBe(404);
    expect((await t.call('owner', 'GET', '/mac/waiting')).status).toBe(403);
    expect((await t.call('mac', 'GET', '/api/state')).status).toBe(403);
    expect((await t.call('owner', 'DELETE', '/api/state')).status).toBe(404);
    expect((await t.call('mac', 'DELETE', '/mac/messages')).status).toBe(404);
  });
});

describe('headers and setup', () => {
  const HEADERS = ['cache-control', 'x-robots-tag', 'content-security-policy', 'x-content-type-options', 'referrer-policy'];
  it('every response carries the standard headers', async () => {
    const t = await setup();
    for (const r of ROUTES) {
      for (const who of ['owner', 'mac', 'nobody'] as Who[]) {
        const res = await t.call(who, r.method, r.path, { body: r.body });
        for (const h of HEADERS) expect(res.headers.get(h), `${r.name} ${who} ${h}`).not.toBeNull();
      }
    }
    const missing = await t.call('owner', 'GET', '/api/nothing');
    expect(missing.headers.get('cache-control')).toBe('no-store, private');
    expect(missing.headers.get('referrer-policy')).toBe('no-referrer');
  });

  for (const key of ['ACCESS_TEAM_DOMAIN', 'ACCESS_AUD_SITE', 'READERS']) {
    it(`without ${key} every path gives 503`, async () => {
      const e = { ...baseEnv };
      delete e[key];
      const t = await setup(e);
      for (const [who, method, path] of [
        ['owner', 'GET', '/'],
        ['owner', 'GET', '/robots.txt'],
        ['owner', 'GET', '/api/state'],
        ['mac', 'GET', '/mac/waiting'],
        ['nobody', 'GET', '/mac/waiting'],
      ] as [Who, string, string][]) {
        const res = await t.call(who, method, path, { e });
        expect(res.status).toBe(503);
        expect(await res.text()).toBe('Not set up.');
        expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      }
    });
  }

  it('robots.txt says disallow all', async () => {
    const t = await setup();
    const res = await t.call('owner', 'GET', '/robots.txt');
    expect(await res.text()).toBe('User-agent: *\nDisallow: /\n');
    expect(res.headers.get('content-type')).toContain('text/plain');
  });
});

describe('origin and content type', () => {
  it('a POST from another origin is refused', async () => {
    const t = await setup();
    expect((await t.call('owner', 'POST', '/api/visit', { origin: 'https://other.example.test' })).status).toBe(403);
    expect((await t.call('owner', 'POST', '/api/visit', { origin: null })).status).toBe(403);
    expect((await t.call('owner', 'POST', `/api/chat/${ITEM}`, { body: { text: 'a' }, origin: 'https://other.example.test' })).status).toBe(403);
    expect((await t.call('owner', 'PUT', `/api/holds/${ITEM}`, { origin: 'https://other.example.test' })).status).toBe(403);
  });
  it('a body that is not declared as JSON is refused', async () => {
    const t = await setup();
    expect((await t.call('owner', 'POST', `/api/chat/${ITEM}`, { raw: '{"text":"a"}', type: 'text/plain' })).status).toBe(403);
    expect((await t.call('owner', 'POST', `/api/chat/${ITEM}`, { raw: '{"text":"a"}', type: null })).status).toBe(403);
  });
  it('takes a body-less DELETE that declares JSON, even with an empty body', async () => {
    const t = await setup();
    await t.call('owner', 'PUT', `/api/holds/${ITEM}`);
    expect((await t.call('owner', 'DELETE', `/api/holds/${ITEM}`, { raw: '' })).status).toBe(204);
    expect((await t.call('owner', 'DELETE', `/api/holds/${ITEM}`, { raw: '', type: null })).status).toBe(403);
  });
});

describe('GET /api/state', () => {
  it('shows who I am, the display, holds, chats and the previous visit', async () => {
    const t = await setup();
    await t.call('owner', 'PUT', `/api/holds/${ITEM}`);
    await t.call('owner', 'POST', `/api/chat/${ITEM}`, { body: { text: 'hello' } });
    const s = await (await t.call('owner', 'GET', '/api/state')).json() as Record<string, any>;
    expect(s.me).toEqual({ label: 'owner', owner: true });
    expect(s.chat).toBe(true);
    expect(s.display).toEqual(exampleDisplay);
    expect(s.receivedAt).toBe(new Date(NOW).toISOString());
    expect(s.holds).toEqual([ITEM]);
    expect(s.previousVisit).toBeNull();
    expect(s.chats[ITEM].messages).toHaveLength(1);
    const locked = await setup(baseEnv, true, true);
    const sam = await locked.call('sam', 'GET', '/api/state');
    expect(sam.status).toBe(403);
    expect(await sam.json()).toEqual({ refused: 'owner-only' });
  });

  it('has chats empty while chat is off', async () => {
    const t = await setup({ ...baseEnv, CHAT: 'off' });
    const s = await (await t.call('owner', 'GET', '/api/state')).json() as Record<string, any>;
    expect(s.chat).toBe(false);
    expect(s.chats).toEqual({});
  });

  it('has null display and receivedAt before any display exists', async () => {
    const t = await setup(baseEnv, false);
    const s = await (await t.call('owner', 'GET', '/api/state')).json() as Record<string, any>;
    expect(s.display).toBeNull();
    expect(s.receivedAt).toBeNull();
    expect(s.holds).toEqual([]);
    expect(s.chats).toEqual({});
  });

  it('gives the last recorded visit, not the one before it', async () => {
    const t = await setup();
    await t.call('owner', 'POST', '/api/visit');
    t.setNow(NOW + 60_000);
    const s1 = await (await t.call('owner', 'GET', '/api/state')).json() as Record<string, any>;
    expect(s1.previousVisit).toBe(new Date(NOW).toISOString());
    await t.call('owner', 'POST', '/api/visit');
    t.setNow(NOW + 120_000);
    const s2 = await (await t.call('owner', 'GET', '/api/state')).json() as Record<string, any>;
    expect(s2.previousVisit).toBe(new Date(NOW + 60_000).toISOString());
    const locked = await setup(baseEnv, true, true);
    const other = await locked.call('sam', 'GET', '/api/state');
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({ refused: 'owner-only' });
  });
});

describe('holds and chat', () => {
  it('sets and lifts a hold', async () => {
    const t = await setup();
    await t.call('owner', 'PUT', `/api/holds/${ITEM}`);
    expect(await t.store.holds(P)).toEqual([ITEM]);
    await t.call('owner', 'DELETE', `/api/holds/${ITEM}`);
    expect(await t.store.holds(P)).toEqual([]);
  });

  it('refuses an item that is not on the display, with 404, and a bad id with 400', async () => {
    const t = await setup();
    expect((await t.call('owner', 'PUT', '/api/holds/nope')).status).toBe(404);
    expect((await t.call('owner', 'PUT', '/api/holds/%E0%A4%A')).status).toBe(400);
    expect((await t.call('owner', 'POST', '/api/chat/nope', { body: { text: 'a' } })).status).toBe(404);
  });

  it('stores a chat message with the reader label, trimmed, and the server id and time', async () => {
    const t = await setup();
    const res = await t.call('owner', 'POST', `/api/chat/${ITEM}`, { body: { text: '  hi  ', from: 'lead', at: '1999-01-01T00:00:00Z', id: 'mine' } });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: 'id-1' });
    const m = (await t.store.chats(P))[ITEM]!.messages[0]!;
    expect(m).toMatchObject({ id: 'id-1', from: 'owner', text: 'hi', at: new Date(NOW).toISOString() });
  });

  it('checks the text length after trimming', async () => {
    const t = await setup();
    for (const text of ['', '   ', 'x'.repeat(2001), 5, null]) {
      expect((await t.call('owner', 'POST', `/api/chat/${ITEM}`, { body: { text } })).status).toBe(400);
    }
    expect((await t.call('owner', 'POST', `/api/chat/${ITEM}`, { body: { text: 'x'.repeat(2000) } })).status).toBe(201);
    expect((await t.call('owner', 'POST', `/api/chat/${ITEM}`, { body: { text: ` ${'x'.repeat(2000)} ` } })).status).toBe(201);
  });

  it('screens his chat text: 422, nothing stored, dates pass', async () => {
    const t = await setup();
    for (const text of ['write to x@example.test', 'call +1 416 555 0100']) {
      const res = await t.call('owner', 'POST', `/api/chat/${ITEM}`, { body: { text } });
      expect(res.status).toBe(422);
      const raw = await res.text();
      expect(JSON.parse(raw)).toEqual({ error: 'text holds an email address or phone number' });
      expect(raw).not.toContain('@');
    }
    expect((await t.store.chats(P))[ITEM]).toBeUndefined();
    expect((await t.call('owner', 'POST', `/api/chat/${ITEM}`, { body: { text: 'by 2026-12-03, please' } })).status).toBe(201);
  });

  it('refuses a body that is not JSON or not an object, without echoing it', async () => {
    const t = await setup();
    for (const raw of ['not json secret-text', '[1]', '"s"', 'null', '{}']) {
      const res = await t.call('owner', 'POST', `/api/chat/${ITEM}`, { raw });
      expect(res.status).toBe(400);
      expect(await res.text()).not.toContain('secret-text');
    }
  });
});

describe('chat on a decided item', () => {
  it('lets the owner chat on a decided item, and the lead sees it', async () => {
    const t = await setup();
    const res = await t.call('owner', 'POST', '/api/chat/d-1', { body: { text: 'a steer' } });
    expect(res.status).toBe(201);
    const list = await (await t.call('mac', 'GET', '/mac/messages')).json() as { messages: { item: string }[] };
    expect(list.messages.map((m) => m.item)).toEqual(['d-1']);
  });
  it('lets the owner lift a hold on a decided item', async () => {
    const t = await setup();
    await t.store.setHold(P, 'd-1', new Date(NOW).toISOString());
    expect((await t.call('owner', 'DELETE', '/api/holds/d-1')).status).toBe(204);
    expect(await t.store.holds(P)).toEqual([]);
    expect((await t.call('owner', 'PUT', '/api/holds/d-1')).status).toBe(404);
  });
});

describe('a stored display that cannot be read', () => {
  it('gives 500 with headers, and a new display write recovers', async () => {
    const t = await setup();
    await t.db.prepare("UPDATE display_chunk SET data = 'AAAA'").bind().run();
    const res = await t.call('owner', 'GET', '/api/state');
    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store, private');
    expect((await t.call('mac', 'PUT', '/mac/display', { body: exampleDisplay })).status).toBe(204);
    expect((await t.call('owner', 'GET', '/api/state')).status).toBe(200);
  });
});

describe('Mac routes', () => {
  async function ask(t: Awaited<ReturnType<typeof setup>>, text = 'hello') {
    await t.call('owner', 'POST', `/api/chat/${ITEM}`, { body: { text } });
  }

  it('counts and lists the waiting messages, and marks them picked up', async () => {
    const t = await setup();
    await ask(t);
    expect(await (await t.call('mac', 'GET', '/mac/waiting')).json()).toEqual({ messages: 1 });
    const list = await (await t.call('mac', 'GET', '/mac/messages')).json() as { messages: { id: string; item: string; from: string; text: string }[] };
    expect(list.messages).toHaveLength(1);
    expect(list.messages[0]).toMatchObject({ id: 'id-1', item: ITEM, from: 'owner', text: 'hello' });
    const res = await t.call('mac', 'POST', '/mac/receipts', { body: { ids: ['id-1', 'unknown'] } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ marked: 1 });
    expect(await (await t.call('mac', 'GET', '/mac/waiting')).json()).toEqual({ messages: 0 });
  });

  it('checks receipts: array of at most 200 strings', async () => {
    const t = await setup();
    for (const body of [{ ids: 'x' }, { ids: [1] }, { ids: Array.from({ length: 201 }, (_, i) => `i${i}`) }, {}]) {
      expect((await t.call('mac', 'POST', '/mac/receipts', { body })).status).toBe(400);
    }
    const ok = await t.call('mac', 'POST', '/mac/receipts', { body: { ids: Array.from({ length: 200 }, (_, i) => `i${i}`) } });
    expect(ok.status).toBe(200);
  });

  it('stores a reply from lead, with the server id and time', async () => {
    const t = await setup();
    const res = await t.call('mac', 'POST', '/mac/replies', { body: { item: ITEM, text: ' ok ', from: 'owner', at: 'x', id: 'mine' } });
    expect(res.status).toBe(201);
    const m = (await t.store.chats(P))[ITEM]!.messages[0]!;
    expect(m).toMatchObject({ id: 'id-1', from: 'lead', text: 'ok', at: new Date(NOW).toISOString() });
  });

  it('checks a reply: item known, text 1 to 4000, no address or phone', async () => {
    const t = await setup();
    const post = (body: unknown) => t.call('mac', 'POST', '/mac/replies', { body });
    expect((await post({ item: ITEM, text: '' })).status).toBe(400);
    expect((await post({ item: ITEM, text: 'x'.repeat(4001) })).status).toBe(400);
    expect((await post({ item: 5, text: 'a' })).status).toBe(400);
    expect((await post({ item: 'nope', text: 'a' })).status).toBe(404);
    const email = await post({ item: ITEM, text: 'write to someone@example.test' });
    expect(email.status).toBe(422);
    expect(await email.json()).toEqual({ error: expect.any(String) });
    expect((await post({ item: ITEM, text: 'call 555 123 4567 now' })).status).toBe(422);
    expect((await post({ item: ITEM, text: 'x'.repeat(4000) })).status).toBe(201);
    expect((await post({ item: 'd-1', text: 'about a decided one' })).status).toBe(201);
  });

  it('settles a chat, and later owner messages are not waiting', async () => {
    const t = await setup();
    await ask(t);
    expect((await t.call('mac', 'POST', '/mac/settle', { body: { item: ITEM } })).status).toBe(204);
    expect((await t.store.chats(P))[ITEM]!.settledAt).toBe(new Date(NOW).toISOString());
    expect(await (await t.call('mac', 'GET', '/mac/waiting')).json()).toEqual({ messages: 0 });
    expect((await t.call('mac', 'POST', '/mac/settle', { body: { item: 'nope' } })).status).toBe(404);
    expect((await t.call('mac', 'POST', '/mac/settle', { body: {} })).status).toBe(400);
  });

  it('replaces the display', async () => {
    const t = await setup();
    const next: Display = { ...exampleDisplay, built: { commit: 'def5678', at: '2026-12-02T10:30:00Z' } };
    expect((await t.call('mac', 'PUT', '/mac/display', { body: next })).status).toBe(204);
    const s = await (await t.call('owner', 'GET', '/api/state')).json() as Record<string, any>;
    expect(s.display.built.commit).toBe('def5678');
  });

  it('works on a first display, before any exists', async () => {
    const t = await setup(baseEnv, false);
    expect((await t.call('mac', 'PUT', '/mac/display', { body: exampleDisplay })).status).toBe(204);
    expect(await (await t.call('mac', 'GET', '/mac/waiting')).json()).toEqual({ messages: 0 });
  });

  it('refuses a display with a phone number, and the old display stays', async () => {
    const t = await setup();
    const bad = structuredClone(exampleDisplay);
    bad.decided[0]!.text = 'Ring 555 123 4567 about it.';
    const res = await t.call('mac', 'PUT', '/mac/display', { body: bad });
    expect(res.status).toBe(422);
    const body = await res.json() as Record<string, unknown>;
    expect(body.error).toEqual(expect.any(String));
    expect(JSON.stringify(body)).not.toContain('555');
    const s = await (await t.call('owner', 'GET', '/api/state')).json() as Record<string, any>;
    expect(s.display).toEqual(exampleDisplay);
  });

  it('refuses a display that is malformed, not JSON, or too large', async () => {
    const t = await setup();
    expect((await t.call('mac', 'PUT', '/mac/display', { body: { format: 1 } })).status).toBe(422);
    const notJson = await t.call('mac', 'PUT', '/mac/display', { raw: 'oops-secret' });
    expect(notJson.status).toBe(400);
    expect(await notJson.text()).not.toContain('oops-secret');
    expect((await t.call('mac', 'PUT', '/mac/display', { raw: ' '.repeat(1_048_577) })).status).toBe(413);
  });

  it('answers with JSON that holds no @', async () => {
    const t = await setup();
    await ask(t);
    const texts: string[] = [];
    for (const [method, path, body] of [
      ['GET', '/mac/waiting', undefined],
      ['GET', '/mac/messages', undefined],
      ['POST', '/mac/receipts', { ids: ['id-1'] }],
      ['POST', '/mac/replies', { item: ITEM, text: 'fine' }],
      ['POST', '/mac/replies', { item: ITEM, text: 'someone@example.test' }],
      ['PUT', '/mac/display', { format: 1 }],
      ['PUT', '/mac/display', { raw: 'x' }],
      ['POST', '/mac/settle', { item: ITEM }],
      ['GET', '/mac/nothing', undefined],
    ] as [string, string, any][]) {
      const res = await t.call('mac', method, path, { body });
      texts.push(await res.text());
    }
    for (const x of texts) expect(x).not.toContain('@');
  });
});

describe('default export', () => {
  it('keeps one key source across requests: the certs are fetched once', async () => {
    const team = await makeTeam();
    let certs = 0;
    const stub = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      if (String(input).includes('/cdn-cgi/access/certs')) {
        certs += 1;
        return Response.json(team.jwks);
      }
      throw new Error('unexpected fetch');
    });
    try {
      const token = await team.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: Date.now() / 1000 + 600 });
      const env = { ...baseEnv, DB: memoryD1(), ASSETS: { fetch: async () => new Response('page') } };
      for (let i = 0; i < 2; i += 1) {
        const res = await scheduledWorker.fetch(
          new Request(ORIGIN + '/api/lock', { headers: { 'Cf-Access-Jwt-Assertion': token } }),
          env as never,
          {},
        );
        expect(res.status).toBe(200);
      }
      expect(certs).toBe(1);
    } finally {
      stub.mockRestore();
    }
  });
});

describe('scheduled', () => {
  it('forgets a chat settled 91 days ago and keeps one settled 89 days ago', async () => {
    const t = await setup();
    const day = 24 * 3600 * 1000;
    const iso = (ms: number) => new Date(ms).toISOString();
    await t.store.addMessage({ project: P, item: 'q-1', from: 'owner', text: 'old' }, 'm-old', iso(NOW - 92 * day));
    await t.store.addMessage({ project: P, item: 'q-2', from: 'owner', text: 'new' }, 'm-new', iso(NOW - 90 * day));
    await t.store.settle(P, 'q-1', iso(NOW - 91 * day));
    await t.store.settle(P, 'q-2', iso(NOW - 89 * day));
    const done: Promise<unknown>[] = [];
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    try {
      await scheduledWorker.scheduled({}, { DB: t.db, ...baseEnv } as never, {
        waitUntil: (p: Promise<unknown>) => { done.push(p); },
      } as never);
      await Promise.all(done);
    } finally {
      vi.useRealTimers();
    }
    const chats = await t.store.chats(P);
    expect(chats['q-1']).toBeUndefined();
    expect(chats['q-2']?.messages).toHaveLength(1);
  });
});

describe('the display is pinned to the project', () => {
  const OTHER = 'aaa-other';
  async function withOther() {
    const t = await setup();
    await t.db.prepare('INSERT INTO display_current (project, version, built_commit, built_at, received_at) VALUES (?, ?, ?, ?, ?)').bind(OTHER, 'v1', 'abc1234', '2026-12-02T10:00:00Z', '2026-12-02T10:00:00Z').run();
    await t.db.prepare('INSERT INTO display_chunk (project, version, seq, data) VALUES (?, ?, ?, ?)').bind(OTHER, 'v1', 0, 'not a display').run();
    return t;
  }

  it('GET /api/state returns the project`s display, not the first one by name', async () => {
    const t = await withOther();
    const res = await t.call('owner', 'GET', '/api/state');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { display: Display }).display).toEqual(exampleDisplay);
  });

  it('with PROJECT missing, state has no display and every /mac/ route is 403', async () => {
    const e = { ...baseEnv };
    delete e.PROJECT;
    const t = await setup(e);
    const res = await t.call('owner', 'GET', '/api/state');
    expect(((await res.json()) as { display: unknown }).display).toBeNull();
    for (const r of ROUTES.filter((x) => x.caller === 'mac')) {
      expect((await t.call('mac', r.method, r.path, { body: r.body })).status, r.name).toBe(403);
    }
  });

  it('PUT /mac/display for another project is refused and nothing changes', async () => {
    const t = await setup();
    const other: Display = { ...exampleDisplay, project: { ...exampleDisplay.project, id: 'another-project' } };
    const res = await t.call('mac', 'PUT', '/mac/display', { body: other });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'display is for another project' });
    expect((await t.store.display(P))?.display).toEqual(exampleDisplay);
    expect(await t.store.display('another-project')).toBeNull();
  });
});

describe('a refused write names its check', () => {
  const named = async (res: Response, check: string) => {
    expect(res.status).toBe(403);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(await res.text()).toBe(`{"refused":"${check}"}`);
  };
  it('a wrong or missing Origin answers {"refused":"origin"}', async () => {
    const t = await setup();
    await named(await t.call('owner', 'POST', '/api/visit', { origin: 'https://other.example.test' }), 'origin');
    await named(await t.call('owner', 'POST', '/api/visit', { origin: null }), 'origin');
    await named(await t.call('sam', 'PUT', `/api/holds/${ITEM}`, { origin: null }), 'origin');
    await named(await t.call('owner', 'DELETE', `/api/holds/${ITEM}`, { origin: 'https://other.example.test' }), 'origin');
    await named(await t.call('owner', 'POST', `/api/chat/${ITEM}`, { body: { text: 'a' }, origin: 'null' }), 'origin');
  });
  it('a body with the wrong or missing type answers {"refused":"type"}', async () => {
    const t = await setup();
    await named(await t.call('owner', 'POST', `/api/chat/${ITEM}`, { raw: '{"text":"a"}', type: 'text/plain' }), 'type');
    await named(await t.call('owner', 'POST', `/api/chat/${ITEM}`, { raw: '{"text":"a"}', type: null }), 'type');
  });
  it('holds nothing from the request in the body', async () => {
    const t = await setup();
    const res = await t.call('owner', 'POST', '/api/visit', { origin: 'https://secret-origin.example.test' });
    expect(await res.text()).not.toContain('secret-origin');
  });
  it('a caller who is not a reader, or not the mac on /mac, still gets the bare Forbidden', async () => {
    const t = await setup();
    for (const [who, path] of [['nobody', '/api/visit'], ['mac', '/api/visit'], ['sam', '/mac/receipts'], ['owner', '/mac/receipts']] as const) {
      const res = await t.call(who, 'POST', path, { body: {}, origin: 'https://other.example.test', type: 'text/plain' });
      expect(res.status).toBe(403);
      expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
      expect(await res.text()).toBe('Forbidden');
    }
  });
});
