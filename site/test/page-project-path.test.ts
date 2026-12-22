// @vitest-environment happy-dom
// Under /p/<id>/ the page's calls go to that project's API; at / nothing changes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST, P } from './answer-chains.ts';
import { fakeCredentials } from './fake-authenticator.ts';
import { fakeIdb } from './fake-idb.ts';
import { sessionWorld } from './session-world.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { LOCK_HEADER, LOCK_HEADER_RE, answerMessage, base64urlDecode, requestMessage } from '../public/app/contract.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { prepareAnswer, holdAnswer, resetHoldState, useHold } from '../public/app/answer.js';
import { apiPath, pageProject, projectOfPath } from '../public/app/project-path.js';
import { pageFetch } from '../public/app/page-fetch.js';
import { VisitKey, makePost, noteState, pageSha256, resetVisitKey } from '../public/app/visit-key.js';
import { nodeVerifyRawForTest } from '../../format/test-p256.ts';
import { ID, itemById } from './fake-hold.ts';

const T0 = new Date('2026-12-03T10:00:00Z');
const utf8 = (s: string) => new TextEncoder().encode(s);
const at = (path: string) => (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}${path}`);

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

type Call = { url: string; init: RequestInit | undefined };
let calls: Call[];
const headerOf = (c: Call): string | null => new Headers(c.init?.headers).get(LOCK_HEADER);

/** The same stub, wherever the page is: the ids ask and the answer's post get the replies a real site gives. */
function stubFetch() {
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const path = new URL(url, 'https://x.test').pathname;
    if (path.endsWith('/answers/ids')) {
      return Promise.resolve(new Response(JSON.stringify({ answer: ID(7), day: '2026-12-03', builtFrom: 'b'.repeat(40), rpId: HOST }), { status: 201 }));
    }
    if (path.endsWith('/answers')) return Promise.resolve(new Response(JSON.stringify({ id: ID(7) }), { status: 201 }));
    return Promise.resolve(new Response('{}', { status: 200 }));
  });
}

beforeEach(() => {
  at('/');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  calls = [];
  vi.stubGlobal('Request', OriginRequest);
  stubFetch();
  resetVisitKey();
  noteState({ display: { project: { id: P } }, answering: { mode: 'on' } });
});
afterEach(() => {
  resetHoldState();
  useHold(null);
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetVisitKey();
  at('/');
});

describe('the project is read from the path', () => {
  it('the project is read from the path', () => {
    expect(projectOfPath('/p/alpha/')).toBe('alpha');
    expect(projectOfPath('/p/a-1/')).toBe('a-1');
    for (const bad of ['/', '/p/alpha', '/p/alpha/x', '/p/Alpha/', '/p/al%70ha/', '/p//', '/p/a.b/', '/p/' + 'a'.repeat(21) + '/']) {
      expect(projectOfPath(bad), bad).toBeNull();
    }
  });

  it('pageProject reads the location on each call', () => {
    expect(pageProject()).toBeNull();
    at('/p/alpha/');
    expect(pageProject()).toBe('alpha');
    at('/p/beta/');
    expect(pageProject()).toBe('beta');
    at('/');
    expect(pageProject()).toBeNull();
  });

  it('apiPath prefixes /api/ paths under a project and nothing else', () => {
    expect(apiPath('/api/state', 'alpha')).toBe('/api/p/alpha/state');
    expect(apiPath('/api/state', null)).toBe('/api/state');
    expect(apiPath('/app/x.js', 'alpha')).toBe('/app/x.js');
  });
});

describe('calls under a project carry its prefix', () => {
  beforeEach(() => at('/p/alpha/'));

  it('sends /api/state as /api/p/alpha/state', async () => {
    await pageFetch('/api/state');
    expect(calls.map((c) => c.url)).toEqual(['/api/p/alpha/state']);
  });

  it('keeps the query', async () => {
    await pageFetch('/api/pulse?since=3&hold=25');
    expect(calls.map((c) => c.url)).toEqual(['/api/p/alpha/pulse?since=3&hold=25']);
  });

  it('leaves a path outside /api/ as it is, untouched', () => {
    const init = { method: 'GET' };
    void pageFetch('/app/x.js', init);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('/app/x.js');
    expect(calls[0]!.init).toBe(init);
  });

  it("never reaches another project's api by naming it", async () => {
    await pageFetch('/api/p/beta/state');
    expect(calls.map((c) => c.url)).toEqual(['/api/p/alpha/p/beta/state']);
  });
});

describe('open routes stay open under a project', () => {
  it('POST /api/answering/begin goes out with no lock header, prefixed', async () => {
    at('/p/alpha/');
    void pageFetch('/api/answering/begin', { method: 'POST', body: '{}' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('/api/p/alpha/answering/begin');
    expect(headerOf(calls[0]!)).toBeNull();
  });
});

/** A world, a real prepare and a real start; the session is held by the visit key. */
async function started() {
  const w = await sessionWorld();
  const post = makePost(w.fetcherFor('owner'));
  const token = (await VisitKey.prepare(post)) as { session: string };
  const credentials = fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });
  expect(await VisitKey.start(token, credentials)).toEqual({});
  const row = w.raw.prepare('SELECT public_key FROM sessions WHERE id = ?').get(token.session) as { public_key: string };
  return { session: token.session, publicKey: row.public_key };
}

describe('the lock signs the prefixed path', () => {
  it('a locked call under /p/alpha/ signs /api/p/alpha/state?x=1', async () => {
    const { session, publicKey } = await started();
    at('/p/alpha/');
    await pageFetch('/api/state?x=1');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('/api/p/alpha/state?x=1');
    const m = LOCK_HEADER_RE.exec(headerOf(calls[0]!)!)!;
    expect(m).not.toBeNull();
    expect(m[1]).toBe(session);
    const message = requestMessage(session, m[2]!, 'GET', '/api/p/alpha/state?x=1', '-');
    expect(await nodeVerifyRawForTest(base64urlDecode(publicKey)!, base64urlDecode(m[3]!)!, utf8(message))).toBe(true);
    const unprefixed = requestMessage(session, m[2]!, 'GET', '/api/state?x=1', '-');
    expect(await nodeVerifyRawForTest(base64urlDecode(publicKey)!, base64urlDecode(m[3]!)!, utf8(unprefixed))).toBe(false);
  });
});

describe('at the root nothing changes', () => {
  it('the same calls go to the same urls and carry the same headers as before', async () => {
    const init = { method: 'POST', body: '{}', keepalive: true };
    void pageFetch('/api/answers', init);
    expect(calls[0]!.url).toBe('/api/answers');
    expect(calls[0]!.init).toBe(init);
    await pageFetch('/api/state?x=1');
    expect(calls[1]!.url).toBe('/api/state?x=1');
    expect(headerOf(calls[1]!)).toBeNull();
    void pageFetch('/app/main.js');
    expect(calls[2]!.url).toBe('/app/main.js');
  });

  it('a signed call at the root signs the unprefixed path', async () => {
    const { session, publicKey } = await started();
    await pageFetch('/api/answering/stop?x=1', { method: 'POST', body: '{}' });
    const m = LOCK_HEADER_RE.exec(headerOf(calls[0]!)!)!;
    expect(calls[0]!.url).toBe('/api/answering/stop?x=1');
    const hash = Buffer.from(await crypto.subtle.digest('SHA-256', utf8('{}') as BufferSource)).toString('base64url');
    const message = requestMessage(session, m[2]!, 'POST', '/api/answering/stop?x=1', hash);
    expect(await nodeVerifyRawForTest(base64urlDecode(publicKey)!, base64urlDecode(m[3]!)!, utf8(message))).toBe(true);
  });
});

describe('what a tap signs is the same in both forms', { timeout: 60_000 }, () => {
  const display = { ...exampleDisplayV2, project: { ...exampleDisplayV2.project, id: 'alpha' } };
  const realSleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /**
   * One tap as the card makes it: the page's own prepareAnswer (its ids ask goes through pageFetch), VisitKey.sign of
   * the offer's hash, then the page's own hold, which posts the answer through pageFetch. Same session, item, fields
   * and clock each time.
   */
  async function tap(session: string) {
    calls = [];
    resetHoldState();
    useIdbFactory(fakeIdb().factory);
    useHold({ fetcher: (url: string, init?: unknown) => pageFetch(url, init as RequestInit), visitKey: VisitKey, answeringChanged: () => {} });
    const asked: Uint8Array[] = [];
    const real = crypto.subtle.sign.bind(crypto.subtle);
    const spy = vi.spyOn(crypto.subtle, 'sign').mockImplementation(((alg: never, key: never, data: BufferSource) => {
      asked.push(new Uint8Array(data as ArrayBuffer).slice());
      return real(alg, key, data);
    }) as never);
    const prepared = await prepareAnswer('v2-tap', display as never, makePost(pageFetch), pageSha256);
    expect(prepared).not.toHaveProperty('error');
    const answer = prepared as { id: string; offers: Record<string, { hash: string }> };
    const hash = answer.offers.proposed!.hash;
    const signature = await VisitKey.sign(hash);
    const signed = { item: 'v2-tap', answer, key: 'proposed', session, signature };
    expect(await holdAnswer(signed as never, 0)).toEqual({ ok: true });
    for (let i = 0; i < 200 && !calls.some((c) => c.url.endsWith('/answers')); i++) await realSleep(5);
    spy.mockRestore();
    const post = calls.find((c) => c.url.endsWith('/answers'));
    expect(post, 'the answer was posted').toBeDefined();
    // Every sign call of the run, as the text of the bytes it was given.
    const signs = asked.map((b) => new TextDecoder().decode(b));
    return { hash, signs, posted: JSON.parse(String(post!.init?.body)), url: post!.url, header: headerOf(post!), ids: calls.find((c) => c.url.endsWith('/answers/ids'))!.url };
  }

  /** A sign call is the lock's when its message is a request message; every other one is an answer's. */
  const isLock = (text: string) => (JSON.parse(text) as unknown[])[0] === 'request';

  it('the bytes signed, the body posted and the hash are equal at / and at /p/alpha/', async () => {
    expect(itemById('v2-tap')).toBeDefined();
    const { session, publicKey } = await started();
    at('/');
    const root = await tap(session);
    at('/p/alpha/');
    const under = await tap(session);

    expect(root.url).toBe('/api/answers');
    expect(under.url).toBe('/api/p/alpha/answers');
    expect(root.ids).toBe('/api/answers/ids');
    expect(under.ids).toBe('/api/p/alpha/answers/ids');
    // The answer's own post is an open route: it carries no lock header in either form.
    expect(root.header).toBeNull();
    expect(under.header).toBeNull();

    expect(root.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(under.hash).toBe(root.hash);
    // Every sign call of each run, none chosen by what it should say: the lock's request signatures differ only in the
    // path, and every other call is the same bytes in both forms.
    expect(under.signs.length).toBe(root.signs.length);
    expect(root.signs.some(isLock)).toBe(true);
    const answersOf = (r: typeof root) => r.signs.filter((s) => !isLock(s));
    expect(answersOf(root).length).toBeGreaterThan(0);
    expect(answersOf(under)).toEqual(answersOf(root));
    const locksOf = (r: typeof root) => r.signs.filter(isLock).map((s) => JSON.parse(s) as string[]);
    expect(locksOf(root).map((m) => [m[0], m[1], m[2], m[3], m[5]])).toEqual(locksOf(under).map((m) => [m[0], m[1], m[2], m[3], m[5]]));
    expect(locksOf(root).map((m) => m[4])).toEqual(['/api/answers/ids']);
    expect(locksOf(under).map((m) => m[4])).toEqual(['/api/p/alpha/answers/ids']);
    // An ECDSA signature differs on every signing; the rest of the body is the same, and each posted signature checks
    // over the bytes the answer was signed from.
    const { signature: rootSig, ...rootRest } = root.posted.answer;
    const { signature: underSig, ...underRest } = under.posted.answer;
    expect(underRest).toEqual(rootRest);
    const message = utf8(answerMessage(session, root.hash));
    expect(answersOf(root)).toEqual([answerMessage(session, root.hash)]);
    for (const sig of [rootSig, underSig]) {
      expect(await nodeVerifyRawForTest(base64urlDecode(publicKey)!, base64urlDecode(sig)!, message)).toBe(true);
    }
  });
});
