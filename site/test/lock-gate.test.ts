// The Worker's lock in front of the reader's /api routes: who passes, which refusal, and what each costs.
import { LOCK_HEADER, OPEN_ROUTES, isOpenRoute } from '../../format/contract.js';
import { madeUpKey } from '../../format/test-p256.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { makeHandler } from '../src/routes.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { newReverifyCache } from '../src/answers-store.ts';
import { d1Store } from '../src/store.ts';
import type { KeySource } from '../src/access.ts';
import { slot as registerSlot } from '../src/slots/register.ts';
import { slot as cardSlot } from '../src/slots/card.ts';
import { slot as sessionSlot } from '../src/slots/session.ts';
import { slot as holdSlot } from '../src/slots/hold.ts';
import { slot as answersSlot } from '../src/slots/answers.ts';
import { slot as switchSlot } from '../src/slots/switch.ts';
import { answersWorld } from './answers-world.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';
import { answersD1 } from './answers-d1.ts';
import { HOST, P, UNTIL, flipByte, idOf, makeChains, put } from './answer-chains.ts';
import { lockHeader, signedInit } from './lock-sign.ts';

const NOW = Date.parse('2026-12-03T10:05:00Z');
const NONE = { refused: 'locked', reason: 'none' };
const ITEM = 'v2-tap';

type Route = { method: string; path: string };

/** A slot route's pattern as the one path it matches: `^\/api\/x$` gives `/api/x`. */
const pathOf = (rx: RegExp): string => rx.source.replace(/^\^/, '').replace(/\$$/, '').replace(/\\\//g, '/');

/** Every reader route the slots add, the routes of routes.ts itself, an unknown path, and the open list. */
const ROUTES: Route[] = (() => {
  const out: Route[] = [];
  const add = (method: string, path: string) => {
    if (!out.some((r) => r.method === method && r.path === path)) out.push({ method, path });
  };
  for (const slot of [registerSlot, cardSlot, sessionSlot, holdSlot, answersSlot, switchSlot]) for (const r of slot.reader) add(r.method, pathOf(r.path));
  add('GET', '/api/state');
  add('POST', '/api/visit');
  add('PUT', '/api/holds/x');
  add('DELETE', '/api/holds/x');
  add('POST', '/api/chat/x');
  add('GET', '/api/nothing');
  for (const [method, path] of OPEN_ROUTES) add(method, path);
  return out;
})();
const LOCKED = ROUTES.filter((r) => !isOpenRoute(r.method, r.path));
const OPEN = ROUTES.filter((r) => isOpenRoute(r.method, r.path));

const bodyOf = (r: Route): string | undefined => (r.method === 'GET' ? undefined : '{}');
const jsonOf = async (res: Response): Promise<unknown> => {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const world = (o: { now?: string } = {}) => answersWorld('on', { locked: true, ...o });
type World = Awaited<ReturnType<typeof world>>;

/** A call signed by the world's session key at time `t` (the world's clock by default). */
async function signed(w: World, method: string, path: string, body?: string, t: number | string = NOW, e: Record<string, unknown> = {}): Promise<Response> {
  return w.send('owner', path, await signedInit(w.sessionKey, w.session.id, method, path, body, t), e);
}

describe('the route table', () => {
  it('covers the slot routes and the open list', () => {
    expect(LOCKED.length).toBeGreaterThan(8);
    expect(OPEN.length).toBe(OPEN_ROUTES.length);
  });

  it('every locked /api route refuses without a header', async () => {
    const w = await world();
    for (const r of LOCKED) {
      const res = await w.send('owner', r.path, { method: r.method, body: bodyOf(r) });
      expect(res.status, `${r.method} ${r.path}`).toBe(401);
      expect(await jsonOf(res), `${r.method} ${r.path}`).toEqual(NONE);
    }
  });

  it('the open list passes the gate', async () => {
    const w = await world();
    for (const r of OPEN) {
      const res = await w.send('owner', r.path, { method: r.method, body: bodyOf(r) });
      const body = (await jsonOf(res)) as { refused?: unknown } | string;
      const label = `${r.method} ${r.path}: ${res.status}`;
      expect(typeof body === 'object' && body !== null ? body.refused : undefined, label).not.toBe('locked');
      expect(res.status, label).not.toBe(413);
    }
  });
});

describe('the header', () => {
  it('a good header reads the state', async () => {
    const w = await world();
    const res = await signed(w, 'GET', '/api/state');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { display: { items: { id: string }[] } | null };
    expect(body.display).not.toBeNull();
    expect(body.display!.items.map((i) => i.id)).toContain(ITEM);
  });

  it('the header is bound to method, path, query and body', async () => {
    const w = await world();
    const state = await signedInit(w.sessionKey, w.session.id, 'GET', '/api/state', undefined, NOW);
    const r1 = await w.send('owner', '/api/state?x=1', state);
    expect(r1.status).toBe(401);
    expect(await r1.json()).toEqual(NONE);

    const chatX = await signedInit(w.sessionKey, w.session.id, 'POST', `/api/chat/${ITEM}`, '{"text":"x"}', NOW);
    const r2 = await w.send('owner', `/api/chat/${ITEM}`, { ...chatX, body: '{"text":"y"}' });
    expect(r2.status).toBe(401);
    expect(await r2.json()).toEqual(NONE);

    const lift = await signedInit(w.sessionKey, w.session.id, 'DELETE', `/api/holds/${ITEM}`, undefined, NOW);
    const r3 = await w.send('owner', `/api/holds/${ITEM}`, { ...lift, method: 'PUT' });
    expect(r3.status).toBe(401);
    expect(await r3.json()).toEqual(NONE);

    const otherPath = await signedInit(w.sessionKey, w.session.id, 'GET', '/api/lock', undefined, NOW);
    const r4 = await w.send('owner', '/api/state', otherPath);
    expect(r4.status).toBe(401);
    expect(await r4.json()).toEqual(NONE);
  });

  it('time: 300 001 ms off either way is refused, 300 000 ms passes', async () => {
    const w = await world();
    for (const t of [NOW - 300_001, NOW + 300_001]) {
      const res = await signed(w, 'GET', '/api/state', undefined, t);
      expect(res.status, String(t)).toBe(401);
      expect(await res.json()).toEqual(NONE);
    }
    for (const t of [NOW - 300_000, NOW + 300_000]) {
      expect((await signed(w, 'GET', '/api/state', undefined, t)).status, String(t)).toBe(200);
    }
  });

  it('a time that is not a safe integer is refused none', async () => {
    const w = await world();
    const res = await signed(w, 'GET', '/api/state', undefined, '9999999999999999');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(NONE);
  });

  it('a malformed header or a bad signature is refused none', async () => {
    const w = await world();
    const good = await lockHeader(w.sessionKey, w.session.id, 'GET', '/api/state', undefined, NOW);
    const [id, t, sig] = good.split('.') as [string, string, string];
    const bad = [
      '',
      'locked',
      `${id}.${t}`,
      `${id.slice(0, 25)}u.${t}.${sig}`,
      `${id.slice(0, 25)}U.${t}.${sig}`,
      `${id}.${t}.${sig}.`,
      `${id}. ${t}.${sig}`,
      `${id}.-${t}.${sig}`,
      `${id}.${t}.${flipByte(sig)}`,
    ];
    for (const value of bad) {
      const res = await w.send('owner', '/api/state', { headers: { [LOCK_HEADER]: value } });
      expect(res.status, JSON.stringify(value)).toBe(401);
      expect(await res.json()).toEqual(NONE);
    }
  });

  it('refusals before the signature say none', async () => {
    const w = await world();
    const stranger = await madeUpKey();
    const unknown = await w.send('owner', '/api/state', await signedInit(stranger, idOf(999), 'GET', '/api/state', undefined, NOW));
    expect(unknown.status).toBe(401);
    expect(await unknown.json()).toEqual(NONE);

    w.raw.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run('2026-12-03T10:04:00.000Z', w.session.id);
    const ended = await w.send('owner', '/api/state', await signedInit(stranger, w.session.id, 'GET', '/api/state', undefined, NOW));
    expect(ended.status).toBe(401);
    expect(await ended.json()).toEqual(NONE);
  });

  it('after a good signature: ended, expired, and ended after a cached chain', async () => {
    const w = await world();
    w.raw.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run('2026-12-03T10:04:00.000Z', w.session.id);
    const ended = await signed(w, 'GET', '/api/state');
    expect(ended.status).toBe(401);
    expect(await ended.json()).toEqual({ refused: 'locked', reason: 'ended' });

    const atUntil = await world({ now: UNTIL });
    const expired = await signed(atUntil, 'GET', '/api/state', undefined, Date.parse(UNTIL));
    expect(expired.status).toBe(401);
    expect(await expired.json()).toEqual({ refused: 'locked', reason: 'expired' });

    const cached = await world();
    expect((await signed(cached, 'GET', '/api/state')).status).toBe(200);
    cached.raw.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run('2026-12-03T10:04:30.000Z', cached.session.id);
    const after = await signed(cached, 'GET', '/api/state');
    expect(after.status).toBe(401);
    expect(await after.json()).toEqual({ refused: 'locked', reason: 'ended' });
  });

  it('after a good signature: a session of a mode no longer current is ended', async () => {
    const w = await answersWorld('off', { locked: true });
    expect((await signed(w, 'GET', '/api/state')).status).toBe(200);
    const res = await signed(w, 'GET', '/api/state', undefined, NOW, { CHECK_OFF: undefined });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ refused: 'locked', reason: 'ended' });
  });
});

describe('the body', () => {
  const over = 'x'.repeat(65_537);

  it('a body over 65 536 bytes is 413, with a length', async () => {
    const w = await world();
    const init = await signedInit(w.sessionKey, w.session.id, 'POST', `/api/chat/${ITEM}`, over, NOW);
    const res = await w.send('owner', `/api/chat/${ITEM}`, { ...init, headers: { ...(init.headers as Record<string, string>), 'Content-Length': String(over.length) } });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'too-large' });
  });

  it('a body over 65 536 bytes is 413, chunked with no length', async () => {
    const w = await world();
    const init = await signedInit(w.sessionKey, w.session.id, 'POST', `/api/chat/${ITEM}`, over, NOW);
    const bytes = new TextEncoder().encode(over);
    let sent = 0;
    const chunked = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent >= bytes.length) return c.close();
        c.enqueue(bytes.slice(sent, sent + 4096));
        sent += 4096;
      },
    });
    const res = await w.send('owner', `/api/chat/${ITEM}`, { ...init, body: chunked });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'too-large' });
  });

  it('a body of exactly 65 536 bytes passes the gate to its route', async () => {
    const w = await world();
    const body = `{"text":"${'a'.repeat(65_536 - 11)}"}`;
    expect(new TextEncoder().encode(body).length).toBe(65_536);
    const res = await signed(w, 'POST', `/api/chat/${ITEM}`, body);
    expect(res.status).toBe(400);
  });

  it('the route still reads its body after a passing check', async () => {
    const w = await world();
    const res = await signed(w, 'POST', `/api/chat/${ITEM}`, '{"text":"hello"}');
    expect(res.status).toBe(201);
    const rows = w.raw.prepare('SELECT text FROM message WHERE item = ?').all(ITEM) as { text: string }[];
    expect(rows.map((r) => r.text)).toContain('hello');
  });

  it('a chunked body that passes is read by its route', async () => {
    const w = await world();
    const text = '{"text":"in parts"}';
    const init = await signedInit(w.sessionKey, w.session.id, 'POST', `/api/chat/${ITEM}`, text, NOW);
    const chunked = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(text.slice(0, 5)));
        c.enqueue(new TextEncoder().encode(text.slice(5)));
        c.close();
      },
    });
    const res = await w.send('owner', `/api/chat/${ITEM}`, { ...init, body: chunked });
    expect(res.status).toBe(201);
  });
});

describe('with answering not set up', () => {
  const unset: [string, Record<string, unknown>][] = [
    ['ANSWERS off', { ANSWERS: undefined }],
    ['REGISTRATION on', { REGISTRATION: 'on', ANSWERS: undefined }],
    ['PROJECT missing', { PROJECT: undefined }],
    ['a malformed ANSWER_KEY', { ANSWER_KEY: '[{"fingerprint":"x"}]' }],
  ];

  it('a well-shaped header is refused', async () => {
    const w = await world();
    for (const [name, e] of unset) {
      const res = await signed(w, 'GET', '/api/state', undefined, NOW, e);
      expect(res.status, name).toBe(401);
      expect(await res.json(), name).toEqual(NONE);
    }
  });

  it('a well-shaped header is refused with no answering deps', async () => {
    const tm = await makeTeam();
    const chains = await makeChains();
    const t = answersD1();
    const { row, sessionKey } = await chains.onSession(idOf(1));
    put(t.raw, 'sessions', row);
    const base = d1Store(t.db);
    const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplayV2), new Date(NOW).toISOString());
    if (!prepared.ok) throw new Error(prepared.error);
    await base.replaceDisplay(prepared, new Date(NOW).toISOString());
    const keys: KeySource = { keys: async (_t, kid) => tm.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
    const handler = makeHandler({ store: base, keys, now: () => NOW, newId: () => idOf(2000), assets: { fetch: async () => new Response('page') } });
    const token = await tm.sign({ iss: `https://${TEAM}`, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: 60_000_000_000 });
    const env = {
      ACCESS_TEAM_DOMAIN: TEAM,
      ACCESS_AUD_SITE: AUD_SITE,
      READERS: 'owner=owner@example.test;sam=sam@example.test',
      MAC_ROUTES: 'on',
      ACCESS_AUD_MAC: AUD_MAC,
      MAC_KEY_ID: KEY_ID,
      CHAT: 'on',
      PROJECT: P,
      SITE_HOST: HOST,
      ANSWERS: 'on',
      ANSWER_KEY: chains.answerKeyText(),
    };
    const init = await signedInit(sessionKey, row.id, 'GET', '/api/state', undefined, NOW);
    const h = new Headers(init.headers);
    h.set('Cf-Access-Jwt-Assertion', token);
    const res = await handler(new Request(`https://${HOST}/api/state`, { headers: h }), env);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(NONE);
  });
});

describe('callers', () => {
  it('a non-owner is refused everywhere', async () => {
    const w = await world();
    for (const r of ROUTES) {
      const res = await w.send('sam', r.path, { method: r.method, body: bodyOf(r) });
      expect(res.status, `${r.method} ${r.path}`).toBe(403);
      expect(await jsonOf(res), `${r.method} ${r.path}`).toEqual({ refused: 'owner-only' });
    }
  });

  it("the Mac's routes are unchanged", async () => {
    const w = await world();
    expect((await w.call('mac', 'GET', '/mac/waiting')).status).toBe(200);
  });
});

describe('queries', () => {
  it('a passing GET /api/state adds exactly 2 queries for the gate, and stays within 40', async () => {
    const open = await answersWorld('on');
    expect((await open.call('owner', 'GET', '/api/state')).status).toBe(200);
    const before = [...open.log];

    const w = await world();
    expect((await signed(w, 'GET', '/api/state')).status).toBe(200);
    const after = [...w.log];

    expect(after.length - before.length).toBe(2);
    expect(after.slice(2)).toEqual(before);
    expect(after[0]).toMatch(/sqlite_master/);
    expect(after[1]).toMatch(/FROM sessions/);
    expect(after.length).toBeLessThanOrEqual(40);
  });
});
