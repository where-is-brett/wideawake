// @vitest-environment happy-dom
// The off session's visit key: S3 in prepare (P1, O1) and the off starter that signs with the device key.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST, P, idOf } from './answer-chains.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import { PUBLIC_KEY_RE, RAW_SIGNATURE_RE, base64urlEncode, certJson, verifyRawSignature } from '../public/app/contract.js';
import { webcryptoVerifyRaw } from '../src/passkey.ts';
import { click, fakeCredentials } from './fake-authenticator.ts';
import { ANSWERING_ON, answeringState } from './fake-answering.ts';
import { fakeIdb } from './fake-idb.ts';
import { sessionWorld } from './session-world.ts';
import { DEVICE_DB, deviceKeyGet, deviceKeyMake, useIdbFactory } from '../public/app/device-key.js';
import { dropReason } from '../public/app/slots/session.js';
import { FROM_SKEW_MS, VisitKey, makePost, noteState, refusalLifted, resetVisitKey, useDropCheck, useOffStart } from '../public/app/visit-key.js';
import { offStarter } from '../public/app/view-switch.js';

const T0 = new Date('2026-12-03T10:00:00Z'); // a whole second: the Worker cuts its time to seconds
const STATE = { display: { project: { id: P } }, answering: { mode: 'on' } };
const ON = { session: idOf(5), from: '2026-12-03T10:00:00Z', until: '2026-12-03T22:00:00Z', mode: 'on', rpId: HOST };
const OFF = { ...ON, mode: 'off', until: '-' };
const FROM = '2026-12-03T09:00:00Z';
const BEGIN = '/api/answering/begin';
const START = '/api/answering/start';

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
  useIdbFactory(null);
  resetVisitKey();
  noteState(STATE);
  useOffStart(offStarter);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  useIdbFactory(null);
  resetVisitKey();
});

/** A post that answers begin with `begin` and every later path with the given answer, recording the bodies. */
function scripted(begin: unknown, answer: { status: number; body: unknown } = { status: 204, body: null }) {
  const log: { path: string; body: object }[] = [];
  const post = async (path: string, body: object) => {
    log.push({ path, body });
    return path.endsWith('/begin') ? { status: 201, body: begin } : answer;
  };
  return { post, log };
}
const anyCreds = async () => fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: await madeUpKey() });
const noteOff = () => noteState({ answering: { mode: 'off' } });

/** A fake IndexedDB holding a kept device key, and the trace of each transaction it ran after that. */
async function keptKey() {
  const trace: string[] = [];
  const fake = fakeIdb({ trace });
  useIdbFactory(fake.factory);
  const made = await deviceKeyMake();
  expect(await made!.keep(FROM)).toBe(true);
  trace.length = 0;
  return { fake, trace, publicKey: made!.publicKey };
}

/** A fake IndexedDB holding a record whose key has a private key's shape but is no CryptoKey, so its sign rejects. */
async function plantLookAlike() {
  const fake = fakeIdb();
  useIdbFactory(fake.factory);
  const made = await deviceKeyMake();
  const lookAlike = { type: 'private', extractable: false, algorithm: { name: 'ECDSA', namedCurve: 'P-256' }, usages: ['sign'] };
  await new Promise<void>((resolve, reject) => {
    const req = fake.factory.open(DEVICE_DB, 1);
    req.addEventListener('upgradeneeded', () => req.result.createObjectStore('device'));
    req.addEventListener('success', () => {
      const tx = req.result.transaction('device', 'readwrite');
      tx.addEventListener('complete', () => {
        req.result.close();
        resolve();
      });
      tx.objectStore('device').put({ privateKey: lookAlike, publicKey: made!.publicKey, from: FROM }, 'current');
    });
    req.addEventListener('error', () => reject(new Error('plant failed')));
  });
}

describe('S3: a begin whose mode is not the noted mode prepares nothing', () => {
  it.each([
    ['noted on, begin answers off', 'on', OFF],
    ['noted off, begin answers on', 'off', ON],
  ] as const)('%s', async (_name, noted, begin) => {
    noteState({ answering: { mode: noted } });
    const sign = vi.spyOn(crypto.subtle, 'sign');
    const starter = vi.fn(offStarter);
    useOffStart(starter);
    const { post, log } = scripted(begin);
    const result = await VisitKey.prepare(post);
    expect(result).toEqual({ error: 'dismissed' });
    expect(log.map((l) => l.path)).toEqual([BEGIN]);
    expect(sign).not.toHaveBeenCalled();
    expect(starter).not.toHaveBeenCalled();
    expect(VisitKey.current()).toBeNull();
    // no token: starting what prepare gave begins nothing
    const credentials = await anyCreds();
    expect(await VisitKey.start(result as object, credentials)).toEqual({ error: 'used' });
    expect(credentials.calls).toEqual([]);
    expect(log.map((l) => l.path)).toEqual([BEGIN]);
  });

  it('with the drop check registered the refusal lifts once, is refused again while stale, and a matching mode gives a token', async () => {
    let seen = answeringState();
    noteState(seen);
    useDropCheck((cur, keyAt) => dropReason(seen, cur, keyAt));
    const sign = vi.spyOn(crypto.subtle, 'sign');
    const { post, log } = scripted(OFF);
    expect(await VisitKey.prepare(post)).toEqual({ error: 'dismissed' });
    expect(refusalLifted()).toBe(true);
    expect(refusalLifted()).toBe(false);
    expect(await VisitKey.prepare(post)).toEqual({ error: 'dismissed' });
    expect(sign).not.toHaveBeenCalled();
    expect(log.map((l) => l.path)).toEqual([BEGIN, BEGIN]);
    seen = answeringState({ answering: { ...ANSWERING_ON, mode: 'off' } });
    noteState(seen);
    const token = await VisitKey.prepare(post);
    expect(token).toEqual({ session: OFF.session, mode: 'off', from: OFF.from, until: '-' });
  });
});

describe('the off session', () => {
  it('an off session starts with no prompt', async () => {
    noteOff();
    const { publicKey } = await keptKey();
    const { post, log } = scripted(OFF);
    const token = (await VisitKey.prepare(post)) as object;
    log.length = 0;
    const credentials = await anyCreds();
    expect(await VisitKey.start(token, credentials)).toEqual({});
    expect(credentials.calls).toEqual([]);
    expect(log).toHaveLength(1);
    expect(log[0]!.path).toBe(START);
    const body = log[0]!.body as Record<string, string>;
    expect(Object.keys(body)).toEqual(['session', 'publicKey', 'deviceKey', 'deviceSignature']);
    expect(body.session).toBe(OFF.session);
    expect(body.deviceKey).toBe(publicKey);
    const cert = certJson({ session: OFF.session, project: P, mode: 'off', publicKey: body.publicKey!, from: OFF.from, until: '-' });
    expect(await verifyRawSignature(publicKey, body.deviceSignature!, cert, webcryptoVerifyRaw)).toBe(true);
    expect(VisitKey.current()).toEqual({ session: OFF.session, mode: 'off', from: OFF.from, until: '-' });
  });

  it('the on session still prompts first', async () => {
    const w = await sessionWorld();
    const post = makePost(w.fetcherFor('owner'));
    const token = (await VisitKey.prepare(post)) as object;
    const credentials = fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });
    const button = document.createElement('button');
    let started: Promise<unknown> | undefined;
    click(button, () => {
      started = VisitKey.start(token, credentials);
    });
    expect(credentials.calls).toEqual([{ method: 'get', sync: true }]);
    expect(await started).toEqual({});
  });

  it('an off start with no device key sends nothing (Question 4)', async () => {
    noteOff();
    useIdbFactory(fakeIdb().factory);
    const { post, log } = scripted(OFF);
    const token = (await VisitKey.prepare(post)) as object;
    log.length = 0;
    expect(await VisitKey.start(token, await anyCreds())).toEqual({ error: 'dismissed' });
    expect(log).toEqual([]);
    expect(VisitKey.current()).toBeNull();
  });

  it('a 403 off start is device-key', async () => {
    noteOff();
    await keptKey();
    const { post, log } = scripted(OFF, { status: 403, body: { error: 'x' } });
    const token = (await VisitKey.prepare(post)) as object;
    expect(await VisitKey.start(token, await anyCreds())).toEqual({ error: 'device-key' });
    expect(log.map((l) => l.path)).toEqual([BEGIN, START]);
    expect(VisitKey.current()).toBeNull();
  });

  it('the session key is never handed to storage', async () => {
    noteOff();
    const { fake, trace } = await keptKey();
    const before = fake.dump('device');
    const { post, log } = scripted(OFF);
    const token = (await VisitKey.prepare(post)) as object;
    expect(await VisitKey.start(token, await anyCreds())).toEqual({});
    expect(trace.filter((t) => t.startsWith('idb:put') || t.startsWith('idb:delete'))).toEqual([]);
    expect(fake.dump('device')).toHaveLength(1);
    expect(fake.dump('device')[0]).toEqual(before[0]);
    for (const { body } of log) {
      for (const [k, v] of Object.entries(body)) {
        expect(k).not.toBe('d');
        expect(typeof v).toBe('string');
        expect(v instanceof CryptoKey).toBe(false);
      }
      expect(JSON.stringify(body)).not.toMatch(/"d":/);
    }
  });

  it("begin's off answer is shape-checked before the certificate is built", async () => {
    noteOff();
    await keptKey();
    const farFrom = new Date(T0.getTime() + FROM_SKEW_MS + 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const rows = [
      ['an until that is not the dash', { ...OFF, until: '2026-12-03T22:00:00Z' }, 'site'],
      ['a mode that is neither', { ...OFF, mode: 'x' }, 'site'],
      ['a from beyond the skew', { ...OFF, from: farFrom }, 'clock'],
    ] as const;
    for (const [name, begin, error] of rows) {
      const starter = vi.fn(offStarter);
      useOffStart(starter);
      const sign = vi.spyOn(crypto.subtle, 'sign');
      const { post, log } = scripted(begin);
      expect(await VisitKey.prepare(post), name).toEqual({ error });
      expect(log.map((l) => l.path), name).toEqual([BEGIN]);
      expect(starter, name).not.toHaveBeenCalled();
      expect(sign, name).not.toHaveBeenCalled();
      sign.mockRestore();
    }
  });
});

describe('the off starter', () => {
  const CERT = certJson({ session: idOf(5), project: P, mode: 'off', publicKey: base64urlEncode((new Uint8Array(65)).fill(4)), from: OFF.from, until: '-' });

  it('gives the kept public half and a 64-byte signature over the certificate', async () => {
    const { publicKey } = await keptKey();
    const got = await offStarter(CERT);
    expect(got).not.toBeNull();
    expect(got!.deviceKey).toBe(publicKey);
    expect(got!.deviceKey).toMatch(PUBLIC_KEY_RE);
    expect(got!.deviceSignature).toMatch(RAW_SIGNATURE_RE);
    expect(await verifyRawSignature(publicKey, got!.deviceSignature, CERT, webcryptoVerifyRaw)).toBe(true);
  });

  it('gives null with no kept key', async () => {
    useIdbFactory(fakeIdb().factory);
    expect(await offStarter(CERT)).toBeNull();
  });

  it("gives null, and never rejects, when the kept record's key looks right but its sign rejects", async () => {
    await plantLookAlike();
    const got = await deviceKeyGet();
    expect(got).not.toBeNull();
    await expect(got!.sign(CERT)).rejects.toThrow();
    await expect(offStarter(CERT)).resolves.toBeNull();
  });

  it('a look-alike key whose sign rejects ends an off start dismissed, with nothing sent', async () => {
    noteOff();
    await plantLookAlike();
    const { post, log } = scripted(OFF);
    const token = (await VisitKey.prepare(post)) as object;
    log.length = 0;
    expect(await VisitKey.start(token, await anyCreds())).toEqual({ error: 'dismissed' });
    expect(log).toEqual([]);
    expect(VisitKey.current()).toBeNull();
  });
});
