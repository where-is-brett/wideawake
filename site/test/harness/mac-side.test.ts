import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newReverifyCache, reverifier } from '../../src/answers-store.ts';
import { d1AnswerStore } from '../../src/answers-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../../src/passkey.ts';
import { DatabaseSync } from 'node:sqlite';
import { harnessRoute } from './page.ts';
import { macRoute } from './mac-side.ts';
import type { MacPlug } from './mac-side.ts';
import { toRequest } from './serve.ts';
import { makeWorld } from './world.ts';
import type { World } from './world.ts';

const ORIGIN = 'http://127.0.0.1:8787';

const owner = (w: World, path: string, body: unknown) =>
  w.handle(
    new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

const act = async (w: World, name: string, body: unknown = {}, plug?: MacPlug) => {
  const req = new Request(`${ORIGIN}/__harness/mac/${name}`, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const res = await macRoute(req, w, plug);
  expect(res).not.toBeNull();
  return res!;
};

type State = {
  display: { items: { id: string; fields: { name: string; text: string }[] }[] };
  chats: Record<string, { messages: { from: string; text: string }[] }>;
};
const state = async (w: World) => (await (await w.handle(new Request(`${ORIGIN}/api/state`))).json()) as State;
const question = (s: State, id: string) => s.display.items.find((i) => i.id === id)?.fields.find((f) => f.name === 'question')?.text;

describe('the made-up Mac side', () => {
  it('reply answers every waiting message with a lead message', async () => {
    const w = await makeWorld({ answering: true });
    expect((await owner(w, '/api/chat/h-tap', { text: 'Is this the one?' })).status).toBe(201);
    const res = await act(w, 'reply');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ replied: 1 });
    const msgs = (await state(w)).chats['h-tap']!.messages;
    const lead = msgs.find((m) => m.from === 'lead');
    expect(lead?.text).toBe('Made-up reply to: Is this the one?');
    expect(await (await act(w, 'reply')).json()).toEqual({ replied: 0 });
  });

  it('change-item changes that item question, and again on a second change', async () => {
    const w = await makeWorld({ answering: true });
    const before = question(await state(w), 'h-tap')!;
    const res = await act(w, 'change-item', { item: 'h-tap' });
    expect(res.status).toBe(200);
    expect(question(await state(w), 'h-tap')).toBe(`${before} (changed)`);
    expect(question(await state(w), 'h-confirm')).not.toContain('(changed)');
    await act(w, 'change-item', { item: 'h-tap' });
    expect(question(await state(w), 'h-tap')).toBe(`${before} (changed) (changed)`);
  });

  it('drop-item removes it, and keeps an earlier change on the others', async () => {
    const w = await makeWorld({ answering: true });
    await act(w, 'change-item', { item: 'h-tap' });
    const res = await act(w, 'drop-item', { item: 'h-session' });
    expect(res.status).toBe(200);
    const s = await state(w);
    expect(s.display.items.some((i) => i.id === 'h-session')).toBe(false);
    expect(question(s, 'h-tap')).toContain('(changed)');
  });

  it('an unknown item is a 404 for change-item and drop-item', async () => {
    const w = await makeWorld({ answering: true });
    expect((await act(w, 'change-item', { item: 'nope' })).status).toBe(404);
    expect((await act(w, 'drop-item', { item: 'nope' })).status).toBe(404);
    expect((await act(w, 'drop-item', {})).status).toBe(400);
  });

  it('settle settles a named item', async () => {
    const w = await makeWorld({ answering: true });
    await owner(w, '/api/chat/h-tap', { text: 'hello' });
    const res = await act(w, 'settle', { item: 'h-tap' });
    expect(res.status).toBe(200);
    expect(await (await w.macFetch('/mac/messages')).json()).toEqual({ messages: [] });
    expect((await act(w, 'settle', { item: 'nope' })).status).toBe(404);
  });

  it('answers and landed answer 501 waiting on a plug when the route is there and none is given', async () => {
    const w = await makeWorld({ answering: true });
    for (const name of ['answers', 'landed']) {
      const res = await act(w, name, { ids: ['x'] });
      expect(res.status).toBe(501);
      expect(await res.json()).toEqual({ waiting: 'a plug' });
    }
  });

  it('answers calls the plug when the route is there', async () => {
    const w = await makeWorld({ answering: true });
    const seen: string[] = [];
    const plug: MacPlug = {
      pickUp: async () => (seen.push('pickUp'), { ok: true }),
      landed: async (_w, _r, ids) => (seen.push(`landed ${ids.join(',')}`), { ok: true }),
    };
    // A world whose Mac fetch finds the route (a stand-in for a later piece).
    const there: World = { ...w, macFetch: async (p, i) => (p === '/mac/answers' ? new Response('{}', { status: 200 }) : w.macFetch(p, i)) };
    expect(await (await act(there, 'answers', {}, plug)).json()).toEqual({ ok: true });
    expect(await (await act(there, 'landed', { ids: ['a', 'b'] }, plug)).json()).toEqual({ ok: true });
    expect(seen).toEqual(['pickUp', 'landed a,b']);
  });

  const withRoute = (w: World): World => ({ ...w, macFetch: async (p, i) => (p === '/mac/answers' ? new Response('{}', { status: 200 }) : w.macFetch(p, i)) });

  it('a plug that returns a waiting marker, or throws, or reports an error, is never a 200', async () => {
    const w = withRoute(await makeWorld({ answering: true }));
    const marker: MacPlug = { pickUp: async () => ({ waiting: 'piece 9' }), landed: async () => ({ waiting: 'piece 9' }) };
    const thrower: MacPlug = {
      pickUp: async () => {
        throw new Error('secret detail');
      },
      landed: async () => {
        throw new Error('secret detail');
      },
    };
    const failing: MacPlug = { pickUp: async () => ({ error: 'answers not read', status: 500 }), landed: async () => ({ error: 'no pickup yet' }) };
    for (const name of ['answers', 'landed']) {
      const a = await act(w, name, { ids: ['x'] }, marker);
      expect(a.status).toBe(501);
      const b = await act(w, name, { ids: ['x'] }, thrower);
      expect(b.status).toBe(501);
      expect(await b.text()).not.toContain('secret');
      expect((await act(w, name, { ids: ['x'] }, failing)).status).toBe(502);
    }
  });

  it('retire-key replaces the answer key: W34 changes, the page key follows, the old key is recorded', async () => {
    const w = await makeWorld({ answering: true });
    const fp = async () => ((await (await w.handle(new Request(`${ORIGIN}/api/state`))).json()) as { answering: { trustedKey: { fingerprint: string } } }).answering.trustedKey.fingerprint;
    const before = await fp();
    expect(before).toBe(w.key.fingerprint);
    const told: string[] = [];
    const plug: MacPlug = { pickUp: async () => ({}), landed: async () => ({}), retired: async (_w, old) => void told.push(old.fingerprint) };
    const res = await act(w, 'retire-key', {}, plug);
    expect(res.status).toBe(200);
    const after = await fp();
    expect(after).not.toBe(before);
    expect(after).toBe(w.key.fingerprint);
    expect(w.retired.map((k) => k.fingerprint)).toEqual([before]);
    expect(w.retired[0]!.until).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(told).toEqual([before]);
    const served = (await (await harnessRoute(new Request(`${ORIGIN}/__harness/key`), w))!.json()) as { spki: string };
    expect(served.spki).toBe(w.key.spki);
    expect(JSON.stringify(await res.json())).not.toContain(w.key.spki);
  });

  const sessionRow = (id: string) => ({ id, project: 'example-project', mode: 'on' as const, from: '2026-12-03T10:00:00Z', until: '2026-12-03T22:00:00Z', begunAt: '2026-12-03T10:00:00.000Z' });
  const storeOf = (w: World) =>
    d1AnswerStore(w.db, reverifier(w.db, null, newReverifyCache(), { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw }));

  it('end-sessions ends every live session and only once', async () => {
    const w = await makeWorld({ answering: true });
    const s = storeOf(w);
    expect(await s.beginSession(sessionRow('0'.repeat(25) + '1'))).toBe('ok');
    expect(await s.beginSession(sessionRow('0'.repeat(25) + '2'))).toBe('ok');
    const live = () => (w.raw.prepare('SELECT COUNT(*) AS n FROM sessions WHERE ended_at IS NULL').get() as { n: number }).n;
    expect(live()).toBe(2);
    const res = await act(w, 'end-sessions');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ended: 2 });
    expect(live()).toBe(0);
    expect(await (await act(w, 'end-sessions')).json()).toEqual({ ended: 0 });
  });

  it('end-sessions answers 501 waiting on piece 8a when the sessions table is not there', async () => {
    const w = await makeWorld({ answering: true });
    const bare: World = { ...w, raw: new DatabaseSync(':memory:') };
    const res = await act(bare, 'end-sessions');
    expect(res.status).toBe(501);
    expect(await res.json()).toEqual({ waiting: 'piece 8a' });
  });

  it('trip-guard makes the schema guard refuse, untrip-guard lets it hold again', async () => {
    const w = await makeWorld({ answering: true });
    const s = storeOf(w);
    expect(await s.beginSession(sessionRow('0'.repeat(25) + '1'))).toBe('ok');
    expect((await act(w, 'trip-guard')).status).toBe(200);
    expect((await act(w, 'trip-guard')).status).toBe(200);
    expect(await s.beginSession(sessionRow('0'.repeat(25) + '2'))).toBe('guard');
    expect((w.raw.prepare("SELECT COUNT(*) AS n FROM sessions WHERE id LIKE '%2'").get() as { n: number }).n).toBe(0);
    expect((await act(w, 'untrip-guard')).status).toBe(200);
    expect((await act(w, 'untrip-guard')).status).toBe(200);
    expect(await s.beginSession(sessionRow('0'.repeat(25) + '2'))).toBe('ok');
  });

  it('an unknown action is a 404, a GET is 405, a foreign Origin is 403, other paths are null', async () => {
    const w = await makeWorld({ answering: true });
    expect((await act(w, 'nope')).status).toBe(404);
    const get = await macRoute(new Request(`${ORIGIN}/__harness/mac/reply`), w);
    expect(get?.status).toBe(405);
    const foreign = await macRoute(
      new Request(`${ORIGIN}/__harness/mac/reply`, { method: 'POST', headers: { Origin: 'http://evil.example.test' }, body: '{}' }),
      w,
    );
    expect(foreign?.status).toBe(403);
    expect(await macRoute(new Request(`${ORIGIN}/__harness/`), w)).toBeNull();
    expect(await macRoute(new Request(`${ORIGIN}/api/state`), w)).toBeNull();
  });

  it('the control page has a button per action, no inline script, and the Worker CSP', async () => {
    const w = await makeWorld({ answering: true });
    const res = await macRoute(new Request(`${ORIGIN}/__harness/control`), w);
    expect(res?.status).toBe(200);
    expect(res?.headers.get('Content-Type')).toContain('text/html');
    expect(res?.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
    const html = await res!.text();
    expect(html).toContain('src="/__harness/control.js"');
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).toContain('Settle chat');
    expect(html).not.toContain('Settle item');
    for (const a of ['reply', 'settle', 'change-item', 'drop-item', 'answers', 'landed', 'retire-key', 'end-sessions', 'trip-guard', 'untrip-guard']) {
      expect(html).toContain(`data-action="${a}"`);
    }
    const js = await macRoute(new Request(`${ORIGIN}/__harness/control.js`), w);
    expect(js?.status).toBe(200);
    expect(js?.headers.get('Content-Type')).toContain('javascript');
    expect(js?.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
    const code = await js!.text();
    expect(code).not.toContain('innerHTML');
    expect(code).toContain('application/json');
  });
});

describe('the route that sends now: as it is, slow, silent or 404', () => {
  // The clock is the test's own: no row waits a second of real time.
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const ID = '0'.repeat(25) + '1';
  const ask = (w: World, signal?: AbortSignal) =>
    w.handle(
      new Request(`${ORIGIN}/api/answers/now`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: ID }),
        ...(signal === undefined ? {} : { signal }),
      }),
    );
  /** What has come of a call so far: its status, 'failed', or null while it waits. */
  const watched = (call: Promise<Response>) => {
    const seen: { got: number | 'failed' | null } = { got: null };
    void call.then(
      (r) => (seen.got = r.status),
      () => (seen.got = 'failed'),
    );
    return seen;
  };
  /** Waits in real time for work under a call that no clock holds. */
  const waitFor = async (done: () => boolean) => {
    const limit = performance.now() + 10_000;
    while (!done()) {
      if (performance.now() > limit) throw new Error('not seen');
      await new Promise((r) => setImmediate(r));
    }
  };
  const look = () => makeWorld({ answering: true, look: true });
  const set = async (w: World, name: string) => expect((await act(w, name)).status, name).toBe(200);

  it('as it is, from the start', async () => {
    const w = await look();
    const res = await ask(w);
    expect([res.status, await res.json(), vi.getTimerCount()]).toEqual([200, { state: 'withdrawn' }, 0]);
  });

  it('after 5 seconds, and not before', async () => {
    const w = await look();
    await set(w, 'now-slow');
    const call = ask(w);
    const seen = watched(call);
    await waitFor(() => vi.getTimerCount() === 1);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(seen.got).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    const res = await call;
    expect([res.status, await res.json()]).toEqual([200, { state: 'withdrawn' }]);
  });

  it('not at all: it ends by itself 16 s after the call, by a timer that holds no process', async () => {
    const w = await look();
    await set(w, 'now-silent');
    let unrefs = 0;
    const faked = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((...a: Parameters<typeof faked>) => {
      const timer = faked(...a) as unknown as { unref(): unknown };
      const unref = timer.unref.bind(timer);
      timer.unref = () => (unrefs++, unref());
      return timer;
    }) as unknown as typeof faked);
    const seen = watched(ask(w));
    await waitFor(() => vi.getTimerCount() === 1);
    expect(unrefs).toBe(1);
    await vi.advanceTimersByTimeAsync(15_900);
    // A whole call of the same world goes through in the meantime.
    expect((await w.handle(new Request(`${ORIGIN}/api/state`))).status).toBe(200);
    expect(seen.got).toBeNull();
    await vi.advanceTimersByTimeAsync(100);
    expect([seen.got, vi.getTimerCount()]).toEqual(['failed', 0]);
  });

  it('not at all: it ends at once when the client gives up, and leaves no timer behind', async () => {
    const w = await look();
    await set(w, 'now-silent');
    const client = new AbortController();
    const seen = watched(ask(w, client.signal));
    await waitFor(() => vi.getTimerCount() === 1);
    client.abort();
    await waitFor(() => seen.got !== null);
    expect([seen.got, vi.getTimerCount()]).toEqual(['failed', 0]);
  });

  it('as 404: what the site itself says with SEND_NOW left out, guards and all, while the state still offers', async () => {
    const w = await look();
    await set(w, 'now-404');
    const without = await look();
    delete without.env.SEND_NOW;
    const said = async (world: World, method: string, origin: string) => {
      const res = await world.handle(
        new Request(`${ORIGIN}/api/answers/now`, {
          method,
          headers: { Origin: origin, 'Content-Type': 'application/json' },
          ...(method === 'POST' ? { body: JSON.stringify({ id: ID }) } : {}),
        }),
      );
      return [res.status, [...res.headers], await res.text()];
    };
    for (const [method, origin] of [['POST', ORIGIN], ['POST', 'http://evil.example.test'], ['GET', ORIGIN]] as const) {
      expect(await said(w, method, origin), `${method} ${origin}`).toEqual(await said(without, method, origin));
    }
    expect((await said(w, 'POST', ORIGIN))[0]).toBe(404);
    expect(((await state(w)) as State & { sendNow?: boolean }).sendNow).toBe(true);
  });

  it('and as it is again', async () => {
    const w = await look();
    await set(w, 'now-404');
    await set(w, 'now-as-is');
    expect((await ask(w)).status).toBe(200);
  });

  it('touches no other path, and stands for its own world only', async () => {
    const w = await look();
    const other = await look();
    for (const name of ['now-slow', 'now-silent', 'now-404']) {
      await set(w, name);
      expect((await w.handle(new Request(`${ORIGIN}/api/state`))).status, name).toBe(200);
      expect((await owner(w, '/api/chat/h-tap', { text: 'still here' })).status, name).toBe(201);
      expect((await w.macFetch('/mac/messages')).status, name).toBe(200);
      expect((await ask(other)).status, name).toBe(200);
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is set from the control page, by a POST of its own origin only', async () => {
    const w = await look();
    const html = await (await macRoute(new Request(`${ORIGIN}/__harness/control`), w))!.text();
    for (const a of ['now-as-is', 'now-slow', 'now-silent', 'now-404']) expect(html).toContain(`data-action="${a}"`);
    const foreign = await macRoute(
      new Request(`${ORIGIN}/__harness/mac/now-404`, { method: 'POST', headers: { Origin: 'http://evil.example.test' }, body: '{}' }),
      w,
    );
    expect([foreign?.status, (await macRoute(new Request(`${ORIGIN}/__harness/mac/now-404`), w))?.status]).toEqual([403, 405]);
    expect((await ask(w)).status).toBe(200);
    expect(await (await act(w, 'now-slow')).json()).toEqual({ sendNow: 'slow' });
    expect(html).toContain('Send now: the route refuses (404) while the state still offers');
  });

  it('is not on the control page, and is no action, for a world without the second tap', async () => {
    const w = await makeWorld({ answering: true });
    const html = await (await macRoute(new Request(`${ORIGIN}/__harness/control`), w))!.text();
    expect(html).toContain('data-action="reply"');
    expect(html).not.toContain('data-action="now-');
    for (const a of ['now-as-is', 'now-slow', 'now-silent', 'now-404']) {
      const res = await act(w, a);
      expect([res.status, await res.json()], a).toEqual([404, { error: 'unknown action' }]);
    }
    expect(w.nowReply).toBe('as-is');
  });
});

describe('toRequest', () => {
  it('keeps the Origin and builds a loopback URL', async () => {
    const req = toRequest('POST', '/api/chat/h-tap?x=1', { origin: ORIGIN, 'content-type': 'application/json', host: 'ignored' }, Buffer.from('{"text":"a"}'), 8787);
    expect(req.url).toBe('http://127.0.0.1:8787/api/chat/h-tap?x=1');
    expect(req.method).toBe('POST');
    expect(req.headers.get('Origin')).toBe(ORIGIN);
    expect(await req.text()).toBe('{"text":"a"}');
  });

  it('gives a GET no body and joins repeated headers', () => {
    const req = toRequest('GET', '/', { 'x-multi': ['a', 'b'] }, Buffer.from('ignored'), 8788);
    expect(req.url).toBe('http://127.0.0.1:8788/');
    expect(req.body).toBeNull();
    expect(req.headers.get('x-multi')).toBe('a, b');
  });
});
