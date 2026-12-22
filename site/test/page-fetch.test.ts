// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolve } from 'node:path';
import { HOST, P } from './answer-chains.ts';
import { nodeVerifyRawForTest } from '../../format/test-p256.ts';
import { LOCK_HEADER, LOCK_HEADER_RE, base64urlDecode, base64urlEncode, requestMessage } from '../public/app/contract.js';
import { fakeCredentials } from './fake-authenticator.ts';
import { sessionWorld } from './session-world.ts';
import type { SessionWorld } from './session-world.ts';
import { VisitKey, makePost, noteState, resetVisitKey } from '../public/app/visit-key.js';
import { lockedRefusal, onLockedRefusal, pageFetch } from '../public/app/page-fetch.js';

const T0 = new Date('2026-12-03T10:00:00Z');
const utf8 = (s: string) => new TextEncoder().encode(s);

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

type Call ={ url: string; init: RequestInit | undefined };
let calls: Call[];
let answer: () => Response;

beforeEach(() => {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}/`);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  vi.stubGlobal('Request', OriginRequest);
  calls = [];
  answer = () => new Response('{}', { status: 200 });
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(answer());
  });
  resetVisitKey();
  noteState({ display: { project: { id: P } }, answering: { mode: 'on' } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetVisitKey();
});

const headerOf = (c: Call): string | null => new Headers(c.init?.headers).get(LOCK_HEADER);

/** A world, a real prepare and a real start, with the page's own fetch put back for the signed calls. */
async function started(): Promise<{ w: SessionWorld; session: string; publicKey: string }> {
  const w = await sessionWorld();
  const post = makePost(w.fetcherFor('owner'));
  const token = (await VisitKey.prepare(post)) as { session: string };
  const credentials = fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });
  expect(await VisitKey.start(token, credentials)).toEqual({});
  const row = w.raw.prepare('SELECT public_key FROM sessions WHERE id = ?').get(token.session) as { public_key: string };
  return { w, session: token.session, publicKey: row.public_key };
}

describe('pageFetch', () => {
  it('an open call goes out at once, before any await', () => {
    const init = { method: 'POST', body: '{}', keepalive: true };
    void pageFetch('/api/answers', init);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('/api/answers');
    expect(calls[0]!.init).toBe(init);
    expect(headerOf(calls[0]!)).toBeNull();
  });

  it('a call to a path outside /api goes out at once, untouched', () => {
    const init = { method: 'GET' };
    void pageFetch('/app/main.js', init);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init).toBe(init);
  });

  it('a locked call with no session goes unsigned', async () => {
    await pageFetch('/api/state', { method: 'GET' });
    expect(calls).toHaveLength(1);
    expect(headerOf(calls[0]!)).toBeNull();
  });

  it('a locked call with a session is signed', async () => {
    const { session, publicKey } = await started();
    const body = '{"a":1}';
    await pageFetch('/api/answering/stop?x=1', { method: 'POST', body });
    const header = headerOf(calls[0]!);
    expect(header).not.toBeNull();
    const m = LOCK_HEADER_RE.exec(header!);
    expect(m).not.toBeNull();
    const [, id, t, sig] = m!;
    expect(id).toBe(session);
    expect(t).toBe(String(Date.now()));
    const hash = base64urlEncode(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(body) as BufferSource)));
    const message = requestMessage(session, t!, 'POST', '/api/answering/stop?x=1', hash);
    expect(await nodeVerifyRawForTest(base64urlDecode(publicKey)!, base64urlDecode(sig!)!, utf8(message))).toBe(true);
    expect(calls[0]!.init?.method).toBe('POST');
    expect(calls[0]!.init?.body).toBe(body);
  });

  it('a locked call with no body signs the dash', async () => {
    const { session, publicKey } = await started();
    await pageFetch('/api/state');
    const m = LOCK_HEADER_RE.exec(headerOf(calls[0]!)!)!;
    const message = requestMessage(session, m[2]!, 'GET', '/api/state', '-');
    expect(await nodeVerifyRawForTest(base64urlDecode(publicKey)!, base64urlDecode(m[3]!)!, utf8(message))).toBe(true);
  });
});

describe('onDrop', () => {
  it('hears every drop with its reason', async () => {
    const heard: string[] = [];
    const off = VisitKey.onDrop((reason) => {
      heard.push(reason);
      expect(VisitKey.current()).toBeNull();
    });
    await started();
    VisitKey.drop('switch');
    await started();
    VisitKey.drop('until');
    expect(heard).toEqual(['switch', 'until']);
    off();
    await started();
    VisitKey.drop('pagehide');
    expect(heard).toEqual(['switch', 'until']);
  });

  it('does not hear a drop with nothing held', () => {
    const heard: string[] = [];
    VisitKey.onDrop((reason) => heard.push(reason));
    VisitKey.drop('pagehide');
    expect(heard).toEqual([]);
  });
});

describe('lockedRefusal', () => {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  it('gives the reason of a locked 401', async () => {
    expect(await lockedRefusal(json(401, { refused: 'locked', reason: 'expired' }))).toEqual({ reason: 'expired' });
  });
  it('gives null for anything else', async () => {
    expect(await lockedRefusal(json(401, {}))).toBeNull();
    expect(await lockedRefusal(json(401, { refused: 'locked', reason: 'x', extra: 1 }))).toBeNull();
    expect(await lockedRefusal(json(403, { refused: 'locked', reason: 'expired' }))).toBeNull();
    expect(await lockedRefusal(new Response('nope', { status: 401 }))).toBeNull();
  });
  it('reads a clone', async () => {
    const res = json(401, { refused: 'locked', reason: 'expired' });
    await lockedRefusal(res);
    expect(await res.json()).toEqual({ refused: 'locked', reason: 'expired' });
  });
});

describe('onLockedRefusal', () => {
  it('hears a locked 401 on a locked call, and nothing else', async () => {
    const heard: string[] = [];
    const off = onLockedRefusal((reason) => heard.push(reason));
    answer = () => new Response(JSON.stringify({ refused: 'locked', reason: 'expired' }), { status: 401 });
    const res = await pageFetch('/api/state');
    expect(res.status).toBe(401);
    expect(heard).toEqual(['expired']);

    answer = () => new Response(JSON.stringify({ error: 'other' }), { status: 401 });
    await pageFetch('/api/state');
    expect(heard).toEqual(['expired']);

    answer = () => new Response(JSON.stringify({ refused: 'locked', reason: 'expired' }), { status: 401 });
    await pageFetch('/api/answers', { method: 'POST', body: '{}' });
    expect(heard).toEqual(['expired']);

    off();
    await pageFetch('/api/state');
    expect(heard).toEqual(['expired']);
  });
});

describe('the page has no direct fetch', () => {
  const dir = `${resolve('site/public/app')}/`;
  const files = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${d}${e.name}/`) : e.name.endsWith('.js') ? [`${d}${e.name}`] : []));
  it('no .js under site/public/app calls fetch but page-fetch.js', () => {
    const offenders = files(dir)
      .filter((f) => !f.endsWith('/page-fetch.js'))
      .filter((f) => {
        const src = readFileSync(f, 'utf8');
        return /(?<![.\w])fetch\s*\(/.test(src) || /makePost\(fetch\)/.test(src) || /\(fetch\)/.test(src);
      });
    expect(offenders).toEqual([]);
  });
});
