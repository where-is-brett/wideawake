// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST, P, idOf, put } from './answer-chains.ts';
import { madeUpKey, nodeVerifyRawForTest } from '../../format/test-p256.ts';
import { answerMessage, base64urlDecode, base64urlEncode, certJson, challengeOfJson } from '../public/app/contract.js';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { d1AnswerStore, newReverifyCache, reverifier } from '../src/answers-store.ts';
import type { D1Like } from '../src/store.ts';
import { click, fakeCredentials } from './fake-authenticator.ts';
import { ANSWERING_ON, answeringState, preparedFor } from './fake-answering.ts';
import { W36, confirmTap, openView, resetCardState, showFace, useAnswering } from '../public/app/view-confirm.js';
import { renderItem } from '../public/app/view-item.js';
import { sessionWorld } from './session-world.ts';
import type { SessionWorld } from './session-world.ts';
import { hasKeyMaterial } from '../src/key-material.ts';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';
import { FROM_SKEW_MS, GET_TIMEOUT_MS, PREPARED_MAX_MS, VisitKey, closedMode, keyAtStart, makePost, modeNow, noteState, pageSha256, resetVisitKey, useOffStart, watchSession } from '../public/app/visit-key.js';

const T0 = new Date('2026-12-03T10:00:00Z'); // a whole second: the Worker cuts its time to seconds
const rows = (w: SessionWorld) => w.raw.prepare('SELECT * FROM sessions ORDER BY id').all() as { id: string }[];
const STATE = { display: { project: { id: P } }, answering: { mode: 'on' } };
const SHAPE = ['from', 'mode', 'session', 'until'];

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

beforeEach(() => {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}/`);
  vi.stubGlobal('Request', OriginRequest);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  resetVisitKey();
  noteState(STATE);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetVisitKey();
});

const postFor = async (o: Parameters<typeof sessionWorld>[0] = {}) => {
  const w = await sessionWorld(o);
  return { w, post: makePost(w.fetcherFor('owner')) };
};
/** A fake post that answers one body. */
const fake = (status: number, body: unknown) => async () => ({ status, body });
const GOOD = { session: idOf(5), from: '2026-12-03T10:00:00Z', until: '2026-12-03T22:00:00Z', mode: 'on', rpId: HOST };
const isError = (r: unknown, e: string) => expect(r).toEqual({ error: e });

describe('the constants', () => {
  it('are the working values', () => {
    expect(FROM_SKEW_MS).toBe(300_000);
    expect(PREPARED_MAX_MS).toBe(600_000);
  });
});

describe('pageSha256', () => {
  it('is the SHA-256 of the bytes', async () => {
    const d = await pageSha256(new TextEncoder().encode('abc'));
    expect(d.length).toBe(32);
    expect(Array.from(d.slice(0, 4))).toEqual([0xba, 0x78, 0x16, 0xbf]);
  });
});

describe('makePost', () => {
  it('sends same-origin JSON and gives status and body', async () => {
    const seen: { path: string; init: Record<string, unknown> }[] = [];
    const post = makePost(async (path: string, init?: object) => {
      seen.push({ path, init: init as Record<string, unknown> });
      return new Response('{"a":1}', { status: 201 });
    });
    const out = await post('/x', { b: 2 });
    expect(out).toEqual({ status: 201, body: { a: 1 } });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.path).toBe('/x');
    expect(seen[0]!.init).toMatchObject({
      method: 'POST', credentials: 'same-origin', mode: 'same-origin', referrerPolicy: 'same-origin', redirect: 'manual',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ b: 2 }),
    });
  });

  it('gives a null body when the answer is not JSON', async () => {
    const post = makePost(async () => new Response('nope', { status: 500 }));
    expect(await post('/x', {})).toEqual({ status: 500, body: null });
  });

  it('rejects when the fetcher rejects', async () => {
    const post = makePost(async () => {
      throw new Error('down');
    });
    await expect(post('/x', {})).rejects.toThrow();
  });

  it('rejects after WRITE_TIMEOUT_MS when nothing answers', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const post = makePost(() => new Promise(() => {}));
    const settled = post('/x', {}).then(() => 'ok', () => 'rejected');
    let done = false;
    void settled.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(await settled).toBe('rejected');
  });
});

describe('prepare', () => {
  it('makes a non-extractable key and begins', async () => {
    const { w, post } = await postFor();
    const spy = vi.spyOn(crypto.subtle, 'generateKey');
    const t = (await VisitKey.prepare(post)) as Record<string, unknown>;
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    expect(Object.isFrozen(t)).toBe(true);
    expect(Object.keys(t).sort()).toEqual(SHAPE);
    expect(t.mode).toBe('on');
    const row = rows(w);
    expect(row).toHaveLength(1);
    expect(t.session).toBe(row[0]!.id);
    expect(t.from).toBe('2026-12-03T10:00:00Z');
    expect(t.until).toBe('2026-12-03T22:00:00Z');
  });

  it('the prepared token holds no key material', async () => {
    const { post } = await postFor();
    const t = (await VisitKey.prepare(post)) as object;
    const seen = new Set<unknown>();
    const walk = (v: unknown) => {
      if (typeof v !== 'object' || v === null || seen.has(v)) return;
      seen.add(v);
      expect(v).not.toBeInstanceOf(CryptoKey);
      expect(Object.keys(v)).not.toContain('d');
      for (const k of Reflect.ownKeys(v)) walk((v as Record<PropertyKey, unknown>)[k]);
    };
    walk(t);
    expect(Object.keys(t).length).toBeGreaterThan(0);
    expect(hasKeyMaterial(t)).toBe(false);
  });

  // The Worker cuts its time to a whole second and the page clock is on one, so the real route
  // reaches the edge from below on the early side and exactly on the late side.
  it('from near now, at its edges, from the real route', async () => {
    for (const [skew, ok] of [[300_000, true], [-300_000, true], [301_000, false], [-300_001, false]] as const) {
      resetVisitKey();
      noteState(STATE);
      const { post } = await postFor({ skewMs: skew });
      const r = await VisitKey.prepare(post);
      if (ok) expect(Object.keys(r).sort(), String(skew)).toEqual(SHAPE);
      else isError(r, 'clock');
    }
  });

  it('from near now, at its four edges, to the millisecond', async () => {
    for (const [d, ok] of [[300_000, true], [-300_000, true], [300_001, false], [-300_001, false]] as const) {
      resetVisitKey();
      noteState(STATE);
      vi.setSystemTime(T0.getTime() - d); // the page's clock is d behind `from`
      const r = await VisitKey.prepare(fake(201, GOOD));
      if (ok) expect(Object.keys(r).sort(), String(d)).toEqual(SHAPE);
      else isError(r, 'clock');
    }
  });

  it('the 422 words guard and mode, and any other status is site', async () => {
    isError(await VisitKey.prepare(fake(422, { error: 'guard' })), 'guard');
    isError(await VisitKey.prepare(fake(422, { error: 'mode' })), 'mode');
    for (const [s, b] of [[422, { error: 'x' }], [422, null], [400, { error: 'guard' }], [500, null], [200, GOOD], [409, { error: 'mode' }]] as const) {
      isError(await VisitKey.prepare(fake(s, b)), 'site');
    }
  });

  it('a planted schema trigger gives guard, from the real route', async () => {
    const { w, post } = await postFor();
    w.raw.exec("CREATE TRIGGER change_session AFTER INSERT ON sessions BEGIN UPDATE sessions SET key = 'x' WHERE id = NEW.id; END");
    isError(await VisitKey.prepare(post), 'guard');
  });

  it('refuses with no project noted, and asks nothing', async () => {
    resetVisitKey();
    const asked = vi.fn(fake(201, GOOD));
    const spy = vi.spyOn(crypto.subtle, 'generateKey');
    isError(await VisitKey.prepare(asked), 'site');
    noteState({ display: { project: {} } });
    noteState({ display: { project: { id: 5 } } });
    isError(await VisitKey.prepare(asked), 'site');
    expect(asked).not.toHaveBeenCalled();
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses an rpId that is not the page host', async () => {
    const { post } = await postFor({ env: { SITE_HOST: 'other.example.test' } });
    isError(await VisitKey.prepare(post), 'site');
  });

  it('refuses a begin of more than twelve hours', async () => {
    isError(await VisitKey.prepare(fake(201, { ...GOOD, until: '2026-12-03T22:00:01Z' })), 'site');
    expect(Object.keys(await VisitKey.prepare(fake(201, GOOD))).sort()).toEqual(SHAPE);
  });

  it('refuses each field missing or misshapen', async () => {
    const bad: [string, unknown][] = [
      ['session', undefined], ['session', 'abc'], ['session', 5], ['session', 'I' + idOf(5).slice(1)], ['session', idOf(5) + '0'],
      ['from', undefined], ['from', '2026-12-03'], ['from', 5], ['from', '2026-12-03T10:00:00.000Z'],
      ['until', undefined], ['until', '-'], ['until', '2026-12-03T09:00:00Z'], ['until', 7],
      ['mode', undefined], ['mode', 'x'], ['mode', 'ON'],
      ['rpId', undefined], ['rpId', 5], ['rpId', 'other.example.test'],
    ];
    for (const [k, v] of bad) {
      const body: Record<string, unknown> = { ...GOOD, [k]: v };
      if (v === undefined) delete body[k];
      expect(await VisitKey.prepare(fake(201, body)), `${k}=${String(v)}`).toEqual({ error: 'site' });
    }
    for (const b of [null, 'x', 5, [], [GOOD]]) isError(await VisitKey.prepare(fake(201, b)), 'site');
  });

  it('a key that does not export as 65 bytes is key', async () => {
    const real = crypto.subtle.exportKey.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'exportKey').mockImplementation((async (f: 'raw', k: CryptoKey) => {
      const raw = (await real(f, k)) as ArrayBuffer;
      return raw.slice(0, 64);
    }) as never);
    isError(await VisitKey.prepare(fake(201, GOOD)), 'key');
  });

  it('a rejecting post rejects', async () => {
    await expect(
      VisitKey.prepare(async () => {
        throw new Error('down');
      }),
    ).rejects.toThrow();
  });

  it('asks begin once, with an empty body', async () => {
    const asked: [string, object][] = [];
    await VisitKey.prepare(async (p: string, b: object) => {
      asked.push([p, b]);
      return { status: 201, body: GOOD };
    });
    expect(asked).toEqual([['/api/answering/begin', {}]]);
  });

  it('Off: the mode off prepares an off session', async () => {
    noteState({ answering: { mode: 'off' } });
    const { w, post } = await postFor({ env: { CHECK_OFF: 'on' } });
    put(w.raw, 'switches', await w.chains.offSwitch(idOf(900), await madeUpKey()));
    const t = (await VisitKey.prepare(post)) as Record<string, unknown>;
    expect([t.mode, t.until]).toEqual(['off', '-']);
    expect(Object.isFrozen(t)).toBe(true);
  });

  it('Off: prepare takes an off begin', async () => {
    noteState({ answering: { mode: 'off' } });
    const t = (await VisitKey.prepare(fake(201, { ...GOOD, mode: 'off', until: '-' }))) as Record<string, unknown>;
    expect(Object.isFrozen(t)).toBe(true);
    expect(t).toEqual({ session: GOOD.session, mode: 'off', from: GOOD.from, until: '-' });
    expect(Object.keys(t).sort()).toEqual(SHAPE);
    isError(await VisitKey.prepare(fake(201, { ...GOOD, mode: 'off', until: GOOD.until })), 'site');
    isError(await VisitKey.prepare(fake(201, { ...GOOD, mode: 'off', until: '' })), 'site');
  });
});

describe('Off: noteState and modeNow', () => {
  it('records the mode from a well-formed state only', () => {
    resetVisitKey();
    expect(modeNow()).toBe('on');
    noteState({ answering: { mode: 'off' } });
    expect(modeNow()).toBe('off');
    for (const s of [null, {}, { answering: { mode: 'x' } }, 5, 'x', [], { answering: null }]) {
      noteState(s);
      expect(modeNow()).toBe('off');
    }
    noteState({ answering: { mode: 'on' } });
    expect(modeNow()).toBe('on');
  });

  it('a held session mode wins over the noted mode; with none, the noted mode, then on', async () => {
    resetVisitKey();
    expect(modeNow()).toBe('on');
    noteState({ answering: { mode: 'off' } });
    expect(modeNow()).toBe('off');
    noteState({ answering: { mode: 'on' } });
    expect(modeNow()).toBe('on');
    noteState(STATE); // the project, for prepare

    const s = await started();
    expect(s.r).toEqual({});
    noteState({ answering: { mode: 'off' } });
    expect(VisitKey.current()?.mode).toBe('on');
    expect(modeNow()).toBe('on');
    VisitKey.drop('until');
    expect(modeNow()).toBe('off');

    noteState({ answering: { mode: 'on' } });
    noteState({ answering: { mode: 'off' } });
    const OFF = { ...GOOD, mode: 'off', until: '-' };
    const { post } = scripted(OFF, { status: 204, body: null });
    const token = (await VisitKey.prepare(post)) as object;
    useOffStart(async () => fakeKeyFields());
    expect(await VisitKey.start(token, await anyCreds())).toEqual({});
    expect(VisitKey.current()?.mode).toBe('off');
    expect(modeNow()).toBe('off');
  });

  it('reset forgets the noted state', () => {
    noteState({ answering: { mode: 'off' } });
    resetVisitKey();
    expect(modeNow()).toBe('on');
  });
});

// ---- start, sign, drop, current ----

const utf8 = (s: string) => new TextEncoder().encode(s);
const HASH = 'ab'.repeat(32);
const credsFor = (w: SessionWorld, over: Record<string, unknown> = {}) =>
  fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key, ...over });
const anyCreds = async () => fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: await madeUpKey() });

/** A post that records each body, around the real one. */
function recording(w: SessionWorld, before?: (path: string) => void) {
  const real = makePost(w.fetcherFor('owner'));
  const log: { path: string; body: object }[] = [];
  const post = async (path: string, body: object) => {
    log.push({ path, body });
    before?.(path);
    return real(path, body);
  };
  return { post, log };
}

/** A store over the world's own database, reading under the trusted key as a reader's request does. */
function trustedStore(w: SessionWorld) {
  const db = {
    prepare: (sql: string) => {
      if (!/^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql)) throw new Error('this store only reads: ' + sql);
      return {
        bind: (...v: unknown[]) => ({
          sql,
          async run(): Promise<never> { throw new Error('this store only reads'); },
          async all<T>() { return { results: w.raw.prepare(sql).all(...(v as never[])) as T[] }; },
          async first<T>() { return (w.raw.prepare(sql).get(...(v as never[])) as T | undefined) ?? null; },
        }),
      };
    },
  } as unknown as D1Like;
  const verify = reverifier(db, w.chains.trust, newReverifyCache(), { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw });
  return d1AnswerStore(db, verify);
}
const publicKeyOf = (w: SessionWorld, id: string) => (w.raw.prepare('SELECT public_key FROM sessions WHERE id = ?').get(id) as { public_key: string }).public_key;

/** A world, a real prepare and a real start. */
async function started(over: Record<string, unknown> = {}) {
  const w = await sessionWorld();
  const { post, log } = recording(w);
  const token = (await VisitKey.prepare(post)) as { session: string; until: string; from: string };
  const credentials = credsFor(w, over);
  const r = await VisitKey.start(token, credentials);
  return { w, post, log, token, credentials, r };
}

/** A post that answers begin with `begin` and every later path with the given answer, recording the bodies. */
function scripted(begin: unknown, answer: { status: number; body: unknown }) {
  const log: { path: string; body: object }[] = [];
  const post = async (path: string, body: object) => {
    log.push({ path, body });
    return path.endsWith('/begin') ? { status: 201, body: begin } : answer;
  };
  return { post, log };
}
const fakeKeyFields = async () => ({ deviceKey: base64urlEncode((await madeUpKey()).raw65), deviceSignature: 'A'.repeat(86) });

describe('start', () => {
  it('get is the first call, made before the click returns', async () => {
    const w = await sessionWorld();
    const { post, log } = recording(w);
    const token = (await VisitKey.prepare(post)) as { session: string; from: string; until: string };
    log.length = 0;
    const real = credsFor(w);
    const seen: unknown[] = [];
    const credentials = { get: (o: unknown) => (seen.push(o), real.get(o as never)) };
    const button = document.createElement('button');
    let p: Promise<unknown> | undefined;
    click(button, () => {
      p = VisitKey.start(token, credentials);
    });
    expect(real.calls).toEqual([{ method: 'get', sync: true }]);
    expect(log).toEqual([]);
    expect(await p).toEqual({});
    const body = log[0]!.body as { publicKey: string };
    const challenge = await challengeOfJson(certJson({ session: token.session, project: P, mode: 'on', publicKey: body.publicKey, from: token.from, until: token.until }), pageSha256);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual({ publicKey: { challenge, rpId: HOST, userVerification: 'required', timeout: 60000 } });
    expect(Object.keys((seen[0] as { publicKey: object }).publicKey).sort()).toEqual(['challenge', 'rpId', 'timeout', 'userVerification']);
    expect(GET_TIMEOUT_MS).toBe(60_000);
  });

  it('starts the session, over the real route, and the store takes the row', async () => {
    const { w, token, r } = await started();
    expect(r).toEqual({});
    const now = VisitKey.current();
    expect(now).toEqual({ session: token.session, mode: 'on', from: token.from, until: token.until });
    expect(Object.isFrozen(now)).toBe(true);
    const live = await trustedStore(w).liveSession(P, token.session);
    expect(live).not.toBeNull();
    expect(live!.publicKey).toBe(publicKeyOf(w, token.session));
  });

  it('a token is taken once', async () => {
    const w = await sessionWorld();
    const token = (await VisitKey.prepare(makePost(w.fetcherFor('owner')))) as object;
    const credentials = credsFor(w);
    expect(await VisitKey.start(token, credentials)).toEqual({});
    expect(await VisitKey.start(token, credentials)).toEqual({ error: 'used' });
    expect(await VisitKey.start({}, credentials)).toEqual({ error: 'used' });
    expect(await VisitKey.start(null as never, credentials)).toEqual({ error: 'used' });
    const other = (await VisitKey.prepare(makePost(w.fetcherFor('owner')))) as object;
    resetVisitKey();
    noteState(STATE);
    expect(await VisitKey.start(other, credentials)).toEqual({ error: 'used' });
    expect(credentials.calls).toHaveLength(1);
  });

  it('a spent token stays spent when its start failed', async () => {
    const w = await sessionWorld();
    const token = (await VisitKey.prepare(makePost(w.fetcherFor('owner')))) as object;
    const credentials = credsFor(w, { userVerified: false });
    expect(await VisitKey.start(token, credentials)).toEqual({ error: 'unlock-check' });
    expect(await VisitKey.start(token, credentials)).toEqual({ error: 'used' });
    expect(credentials.calls).toHaveLength(1);
  });

  it('an aged token asks for no prompt', async () => {
    const { post } = scripted(GOOD, { status: 204, body: null });
    const t1 = (await VisitKey.prepare(post)) as object;
    const t2 = (await VisitKey.prepare(post)) as object;
    const credentials = await anyCreds();
    vi.setSystemTime(T0.getTime() + PREPARED_MAX_MS);
    expect(await VisitKey.start(t1, credentials)).toEqual({});
    expect(credentials.calls).toHaveLength(1);
    VisitKey.drop('x');
    vi.setSystemTime(T0.getTime() + PREPARED_MAX_MS + 1);
    expect(await VisitKey.start(t2, credentials)).toEqual({ error: 'stale' });
    expect(credentials.calls).toHaveLength(1);
  });

  it('his cancel and other failures', async () => {
    const dom = (name: string) => ({ get: async () => { throw new DOMException('x', name); } });
    const cases: [string, unknown, string][] = [
      ['NotAllowedError', dom('NotAllowedError'), 'dismissed'],
      ['AbortError', dom('AbortError'), 'dismissed'],
      ['SecurityError', dom('SecurityError'), 'passkey'],
      ['a sync throw', { get: () => { throw new Error('x'); } }, 'passkey'],
      ['undefined', undefined, 'passkey'],
    ];
    for (const [name, credentials, error] of cases) {
      const w = await sessionWorld();
      const token = (await VisitKey.prepare(makePost(w.fetcherFor('owner')))) as object;
      expect(await VisitKey.start(token, credentials), name).toEqual({ error });
      expect(VisitKey.current(), name).toBeNull();
    }
    const w = await sessionWorld();
    const token = (await VisitKey.prepare(makePost(w.fetcherFor('owner')))) as object;
    expect(await VisitKey.start(token, credsFor(w, { userVerified: false }))).toEqual({ error: 'unlock-check' });
    expect(VisitKey.current()).toBeNull();
  });

  it('other statuses and words from the site', async () => {
    for (const [status, body, error] of [[409, { error: 'used' }, 'used'], [409, { error: 'stale' }, 'stale'], [422, { error: 'mode' }, 'mode'], [422, { error: 'BAD WORD' }, 'site'], [500, null, 'site'], [403, { error: 'x' }, 'site']] as const) {
      const { post } = scripted(GOOD, { status, body });
      const token = (await VisitKey.prepare(post)) as object;
      expect(await VisitKey.start(token, await anyCreds()), String(status)).toEqual({ error });
      expect(VisitKey.current()).toBeNull();
    }
    const token = (await VisitKey.prepare(async (p: string) => {
      if (p.endsWith('/begin')) return { status: 201, body: GOOD };
      throw new Error('down');
    })) as object;
    await expect(VisitKey.start(token, await anyCreds())).rejects.toThrow();
  });
});

describe('sign', () => {
  it('signs the answer message with the session key', async () => {
    const { w, token } = await started();
    const sig = await VisitKey.sign(HASH);
    expect(sig).toHaveLength(86);
    const pub = base64urlDecode(publicKeyOf(w, token.session));
    expect(await nodeVerifyRawForTest(pub!, base64urlDecode(sig)!, utf8(answerMessage(token.session, HASH)))).toBe(true);
    expect(await nodeVerifyRawForTest(pub!, base64urlDecode(sig)!, utf8(answerMessage(token.session, 'cd'.repeat(32))))).toBe(false);
  });

  it('refuses a misshapen hash, and any hash with no session', async () => {
    await expect(VisitKey.sign(HASH)).rejects.toThrow();
    await started();
    for (const bad of ['AB', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), undefined, 5, null]) {
      await expect(VisitKey.sign(bad as never), String(bad)).rejects.toThrow();
    }
    expect(await VisitKey.sign(HASH)).toHaveLength(86);
  });

  it('is refused once the session ends at its until', async () => {
    const { token } = await started();
    vi.setSystemTime(Date.parse(token.until) - 1);
    expect(await VisitKey.sign(HASH)).toHaveLength(86);
    vi.setSystemTime(Date.parse(token.until));
    await expect(VisitKey.sign(HASH)).rejects.toThrow();
    expect(VisitKey.current()).toBeNull();
    expect(closedMode()).toBe('on');
  });

  it('a drop while it signs makes it reject', async () => {
    await started();
    const p = VisitKey.sign(HASH);
    VisitKey.drop('pagehide');
    await expect(p).rejects.toThrow();
  });
});

describe('the session key is never stored, never sent', () => {
  it('is not extractable, and nothing posted carries key material', async () => {
    const w = await sessionWorld();
    const { post, log } = recording(w);
    const real = crypto.subtle.generateKey.bind(crypto.subtle) as (...a: unknown[]) => Promise<CryptoKeyPair>;
    let pair: CryptoKeyPair | undefined;
    vi.spyOn(crypto.subtle, 'generateKey').mockImplementation((async (...a: unknown[]) => (pair = await real(...a))) as never);
    const open = vi.fn();
    const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', { value: { open }, configurable: true, writable: true });
    try {
      const token = (await VisitKey.prepare(post)) as object;
      expect(await VisitKey.start(token, credsFor(w))).toEqual({});
      await VisitKey.sign(HASH);
    } finally {
      if (original === undefined) delete (globalThis as { indexedDB?: unknown }).indexedDB;
      else Object.defineProperty(globalThis, 'indexedDB', original);
    }
    expect(pair!.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('pkcs8', pair!.privateKey)).rejects.toThrow();
    await expect(crypto.subtle.exportKey('jwk', pair!.privateKey)).rejects.toThrow();
    expect(log.map((l) => l.path)).toEqual(['/api/answering/begin', '/api/answering/start']);
    for (const { body } of log) {
      expect(hasKeyMaterial(body)).toBe(false);
      for (const v of Object.values(body)) expect(v).not.toBeInstanceOf(CryptoKey);
    }
    expect(open).not.toHaveBeenCalled();
  });
});

describe('drop and current', () => {
  it('drop forgets the key and records the mode', async () => {
    let ran = 0;
    watchSession(() => void ran++);
    expect(closedMode()).toBeNull();
    await started();
    expect(ran).toBe(1);
    VisitKey.drop('x');
    expect(ran).toBe(2);
    expect(VisitKey.current()).toBeNull();
    await expect(VisitKey.sign(HASH)).rejects.toThrow();
    expect(closedMode()).toBe('on');
    VisitKey.drop('y');
    expect(ran).toBe(2);
    expect(closedMode()).toBe('on');
    await started();
    expect(closedMode()).toBeNull();
    expect(ran).toBe(3);
  });

  it('a drop for a switch leaves no closed mode', async () => {
    await started();
    VisitKey.drop('switch');
    expect(closedMode()).toBeNull();
  });

  it('a drop while start awaits wins', async () => {
    const w = await sessionWorld();
    const { post } = recording(w, (path) => {
      if (path.endsWith('/start')) VisitKey.drop('pagehide');
    });
    const token = (await VisitKey.prepare(post)) as object;
    await VisitKey.start(token, credsFor(w));
    expect(VisitKey.current()).toBeNull();
    await expect(VisitKey.sign(HASH)).rejects.toThrow();
  });

  it('current() at or past until drops first, and queues the redraw outside the caller', async () => {
    let ran = 0;
    const { token } = await started();
    watchSession(() => void ran++);
    const timer = vi.spyOn(globalThis, 'setTimeout');
    vi.setSystemTime(Date.parse(token.until) - 1);
    expect(VisitKey.current()).not.toBeNull();
    expect(ran).toBe(0);
    vi.setSystemTime(Date.parse(token.until));
    expect(VisitKey.current()).toBeNull();
    expect(ran).toBe(1);
    expect(timer.mock.calls.some((c) => c[1] === 0)).toBe(true);
    expect(closedMode()).toBe('on');
  });

  it('keyAtStart at or past until ends the session as current() does, with no current() call first', async () => {
    let ran = 0;
    noteState({ ...STATE, answering: { mode: 'on', trustedKey: { fingerprint: 'aaaaaaaaaaaaaaaaaaaa' } } });
    const { token } = await started();
    watchSession(() => void ran++);
    vi.setSystemTime(Date.parse(token.until) - 1);
    expect(keyAtStart()).toBe('aaaaaaaaaaaaaaaaaaaa');
    expect(ran).toBe(0);
    vi.setSystemTime(Date.parse(token.until));
    expect(keyAtStart()).toBeNull();
    expect(ran).toBe(1);
    expect(closedMode()).toBe('on');
    expect(VisitKey.current()).toBeNull();
  });

  it('the watcher is cleared with null, and reset forgets the session', async () => {
    let ran = 0;
    watchSession(() => void ran++);
    watchSession(null);
    await started();
    VisitKey.drop('x');
    expect(ran).toBe(0);
    await started();
    resetVisitKey();
    expect(VisitKey.current()).toBeNull();
    expect(closedMode()).toBeNull();
  });

  it('VisitKey is frozen', () => {
    expect(Object.isFrozen(VisitKey)).toBe(true);
    expect(Object.keys(VisitKey).sort()).toEqual(['current', 'drop', 'onDrop', 'prepare', 'sign', 'signRequest', 'start']);
  });
});

describe('a drop during start is dismissed, and the card draws no W36', () => {
  const flushAll = async () => {
    for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0));
  };
  /** Plugs the real card over the real VisitKey, opens a tap item and lets its prepare come. */
  async function card(post: (p: string, b: object) => Promise<{ status: number; body: unknown }>, credentials: unknown, over: Record<string, unknown> = {}) {
    const state = answeringState(over);
    noteState(STATE);
    if (over.answering !== undefined) noteState({ answering: over.answering });
    useAnswering({
      prepareAnswer: async (itemId: string, display: any) => preparedFor(display.items.find((i: { id: string }) => i.id === itemId), 'h') as object,
      visitKey: VisitKey as never,
      preparedMaxMs: PREPARED_MAX_MS,
      post,
      sha256: pageSha256,
      credentials,
      give: async () => ({ ok: true }),
    });
    const view = openView(state, 'v2-tap', { key: 'item', from: null }) as { line: unknown } | null;
    await flushAll();
    showFace('face');
    vi.setSystemTime(Date.now() + 700);
    return { state, view: view! };
  }
  const afterwards = async (state: unknown, view: { line: unknown }, result: unknown) => {
    expect(result).toBe('refused');
    expect(view.line).not.toBe(W36);
    expect(view.line).toBeNull();
    expect((renderItem(state as never, 'v2-tap', new Date(Date.now())) as HTMLElement).textContent).not.toContain(W36);
    expect(VisitKey.current()).toBeNull();
    await expect(VisitKey.sign(HASH)).rejects.toThrow();
  };
  afterEach(() => {
    resetCardState();
  });

  it('a drop after get resolves, before the post', async () => {
    const w = await sessionWorld();
    const { post, log } = recording(w);
    const real = credsFor(w);
    const credentials = {
      get: async (o: never) => {
        const r = await real.get(o);
        VisitKey.drop('pagehide');
        return r;
      },
    };
    const { state, view } = await card(post, credentials);
    const result = await confirmTap(view as never, 'proposed');
    expect(log.some((l) => l.path.endsWith('/start'))).toBe(false);
    await afterwards(state, view, result);
  });

  it('a drop after the start post returns 204: the site session stays open but unusable, no key held', async () => {
    const w = await sessionWorld();
    const { post: base } = recording(w);
    const statuses: number[] = [];
    const post = async (p: string, b: object) => {
      const r = await base(p, b);
      if (p.endsWith('/start')) {
        statuses.push(r.status);
        VisitKey.drop('pagehide');
      }
      return r;
    };
    const { state, view } = await card(post, credsFor(w));
    const result = await confirmTap(view as never, 'proposed');
    expect(statuses).toEqual([204]);
    await afterwards(state, view, result);
  });

  it('Off: a drop on the off path after the starter', async () => {
    const OFF = { ...GOOD, mode: 'off', until: '-' };
    const { post, log } = scripted(OFF, { status: 204, body: null });
    const fields = await fakeKeyFields();
    useOffStart(async () => {
      VisitKey.drop('pagehide');
      return fields;
    });
    const { state, view } = await card(post, await anyCreds(), { answering: { ...ANSWERING_ON, mode: 'off' } });
    const result = await confirmTap(view as never, 'proposed');
    expect(log.some((l) => l.path.endsWith('/start'))).toBe(false);
    await afterwards(state, view, result);
  });
});

describe('current carries from, and the key noted before prepare', () => {
  it('current() carries from for an on session and for an off one', async () => {
    const s = await started();
    expect(VisitKey.current()?.from).toBe(s.token.from);
    expect(VisitKey.current()?.from).toBe('2026-12-03T10:00:00Z');
    resetVisitKey();
    noteState(STATE);
    noteState({ answering: { mode: 'off' } });
    const OFF = { ...GOOD, mode: 'off', until: '-', from: '2026-12-03T10:00:00Z' };
    const { post } = scripted(OFF, { status: 204, body: null });
    const token = (await VisitKey.prepare(post)) as object;
    useOffStart(async () => fakeKeyFields());
    expect(await VisitKey.start(token, await anyCreds())).toEqual({});
    expect(VisitKey.current()).toEqual({ session: OFF.session, mode: 'off', from: OFF.from, until: '-' });
  });

  it('keyAtStart is the fingerprint noted when the session was prepared, not a later one', async () => {
    expect(keyAtStart()).toBeNull();
    noteState({ ...STATE, answering: { mode: 'on', trustedKey: { fingerprint: 'aaaaaaaaaaaaaaaaaaaa' } } });
    const w = await sessionWorld();
    const { post } = recording(w);
    const token = (await VisitKey.prepare(post)) as object;
    noteState({ ...STATE, answering: { mode: 'on', trustedKey: { fingerprint: 'bbbbbbbbbbbbbbbbbbbb' } } });
    expect(await VisitKey.start(token, credsFor(w))).toEqual({});
    expect(keyAtStart()).toBe('aaaaaaaaaaaaaaaaaaaa');
    VisitKey.drop('x');
    expect(keyAtStart()).toBeNull();
    noteState({ ...STATE, answering: { mode: 'on' } });
    const again = (await VisitKey.prepare(recording(w).post)) as object;
    expect(await VisitKey.start(again, credsFor(w))).toEqual({});
    expect(keyAtStart()).toBeNull();
  });
});

describe('a second start replaces the first', () => {
  it('drops the held session with the reason replaced, so none is forgotten silently', async () => {
    let ran = 0;
    const { post } = scripted(GOOD, { status: 204, body: null });
    const t1 = (await VisitKey.prepare(post)) as object;
    const t2 = (await VisitKey.prepare(post)) as object;
    watchSession(() => void ran++);
    const credentials = await anyCreds();
    await VisitKey.start(t1, credentials);
    expect(ran).toBe(1);
    await VisitKey.start(t2, credentials);
    expect(ran).toBe(3);
    expect(closedMode()).toBeNull();
    expect(VisitKey.current()).not.toBeNull();
  });
});

describe('Off: start', () => {
  const OFF = { ...GOOD, mode: 'off', until: '-' };

  it('an off token asks no prompt, and with no starter sends nothing', async () => {
    noteState({ answering: { mode: 'off' } });
    const { post, log } = scripted(OFF, { status: 204, body: null });
    const token = (await VisitKey.prepare(post)) as object;
    log.length = 0;
    const credentials = await anyCreds();
    expect(await VisitKey.start(token, credentials)).toEqual({ error: 'dismissed' });
    expect(credentials.calls).toEqual([]);
    expect(log).toEqual([]);
    expect(VisitKey.current()).toBeNull();
    expect(await VisitKey.start(token, credentials)).toEqual({ error: 'used' });
  });

  it('a starter that gives nothing, or a misshapen key, sends nothing', async () => {
    noteState({ answering: { mode: 'off' } });
    const good = await fakeKeyFields();
    for (const result of [null, undefined, {}, { ...good, deviceKey: 'x' }, { ...good, deviceSignature: 'A' }, 5]) {
      const { post, log } = scripted(OFF, { status: 204, body: null });
      const token = (await VisitKey.prepare(post)) as object;
      log.length = 0;
      useOffStart(async () => result as never);
      const credentials = await anyCreds();
      expect(await VisitKey.start(token, credentials), JSON.stringify(result)).toEqual({ error: 'dismissed' });
      expect(credentials.calls).toEqual([]);
      expect(log).toEqual([]);
    }
  });

  it('a starter that throws is dismissed', async () => {
    noteState({ answering: { mode: 'off' } });
    const { post, log } = scripted(OFF, { status: 204, body: null });
    const token = (await VisitKey.prepare(post)) as object;
    log.length = 0;
    useOffStart(async () => {
      throw new Error('x');
    });
    expect(await VisitKey.start(token, await anyCreds())).toEqual({ error: 'dismissed' });
    expect(log).toEqual([]);
  });

  it('a starter that signs: the cert it gets, the exact body, and a held off session', async () => {
    noteState({ answering: { mode: 'off' } });
    const { post, log } = scripted(OFF, { status: 204, body: null });
    const token = (await VisitKey.prepare(post)) as object;
    log.length = 0;
    const fields = await fakeKeyFields();
    const certs: string[] = [];
    useOffStart(async (cert) => (certs.push(cert), fields));
    const credentials = await anyCreds();
    expect(await VisitKey.start(token, credentials)).toEqual({});
    expect(credentials.calls).toEqual([]);
    expect(log).toHaveLength(1);
    expect(log[0]!.path).toBe('/api/answering/start');
    const body = log[0]!.body as Record<string, string>;
    expect(Object.keys(body)).toEqual(['session', 'publicKey', 'deviceKey', 'deviceSignature']);
    expect(body).toMatchObject({ session: OFF.session, ...fields });
    expect(certs).toEqual([certJson({ session: OFF.session, project: P, mode: 'off', publicKey: body.publicKey!, from: OFF.from, until: '-' })]);
    const now = VisitKey.current();
    expect(now).toEqual({ session: OFF.session, mode: 'off', from: OFF.from, until: '-' });
    expect(Object.isFrozen(now)).toBe(true);
    expect(await VisitKey.start(token, credentials)).toEqual({ error: 'used' });
    vi.setSystemTime(T0.getTime() + 10 * 24 * 3600_000);
    expect(VisitKey.current()).not.toBeNull();
    expect(await VisitKey.sign(HASH)).toHaveLength(86);
  });

  it('a 403 is device-key, a 409 used, and each leaves no session', async () => {
    noteState({ answering: { mode: 'off' } });
    for (const [status, body, error] of [[403, { error: 'x' }, 'device-key'], [409, { error: 'used' }, 'used'], [422, { error: 'mode' }, 'mode'], [500, null, 'site']] as const) {
      const { post } = scripted(OFF, { status, body });
      const token = (await VisitKey.prepare(post)) as object;
      const fields = await fakeKeyFields();
      useOffStart(async () => fields);
      expect(await VisitKey.start(token, await anyCreds()), String(status)).toEqual({ error });
      expect(VisitKey.current()).toBeNull();
    }
  });
});
