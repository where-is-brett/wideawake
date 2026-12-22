// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { madeUpKey } from '../../format/test-p256.ts';
import { base64urlEncode } from '../public/app/contract.js';
import { REG_PREPARED_MAX_MS, makePost, prepareRegistration, register } from '../public/app/register.js';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';
import { click, fakeCredentials } from './fake-authenticator.ts';

const HOST = 'dash.example.test';
const bytes = (n: number, v = 7) => new Uint8Array(n).fill(v);
type Answer = { status: number; body: unknown; ended: boolean } | null;
type Sent = { path: string; body: unknown };

function fakePost(answer: Answer) {
  const sent: Sent[] = [];
  const post = async (path: string, body: object) => {
    sent.push({ path, body });
    return answer;
  };
  return { post, sent };
}
const good = (over: Record<string, unknown> = {}) => ({
  status: 201,
  ended: false,
  body: { challenge: base64urlEncode(bytes(32)), rpId: HOST, userId: base64urlEncode(bytes(16, 9)), ...over },
});
const prepared = () => Object.freeze({ challenge: bytes(32, 3), rpId: HOST, userId: bytes(16, 5), at: Date.now() });
const makeFake = async (extra: Record<string, unknown> = {}) => {
  const key = await madeUpKey();
  return { key, fake: fakeCredentials({ hostname: HOST, origin: 'https://' + HOST, key, ...extra }) };
};

describe('makePost', () => {
  const reply = (status: number, json: () => Promise<unknown>, type = 'basic') => ({ ok: status < 300, status, type, json });
  afterEach(() => vi.useRealTimers());

  it("sends write.js's init", async () => {
    const calls: { url: string; init: Record<string, unknown> }[] = [];
    const post = makePost(async (url: string, init?: object) => {
      calls.push({ url, init: init as Record<string, unknown> });
      return reply(201, async () => ({ a: 1 }));
    });
    const got = await post('/api/x', { k: 'v' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/x');
    const { signal, ...rest } = calls[0].init;
    expect(rest).toEqual({
      method: 'POST',
      credentials: 'same-origin',
      mode: 'same-origin',
      redirect: 'manual',
      referrerPolicy: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: '{"k":"v"}',
    });
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(got).toEqual({ status: 201, body: { a: 1 }, ended: false });
  });
  it('gives null for a thrown fetch', async () => {
    const post = makePost(async () => {
      throw new TypeError('network');
    });
    expect(await post('/p', {})).toBeNull();
  });
  it('gives null for a fetch that never answers, after the write timeout', async () => {
    vi.useFakeTimers();
    const post = makePost(() => new Promise(() => {}));
    const p = post('/p', {});
    await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS + 1);
    expect(await p).toBeNull();
  });
  it('gives null when the body outlasts the write timeout', async () => {
    vi.useFakeTimers();
    const post = makePost(async () => reply(201, () => new Promise(() => {})));
    const p = post('/p', {});
    await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS + 1);
    expect(await p).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('aborts the request when the write timeout passes', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const post = makePost((_url: string, init?: object) => {
      signal = (init as { signal: AbortSignal }).signal;
      return new Promise(() => {});
    });
    const p = post('/p', {});
    expect(signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS + 1);
    expect(await p).toBeNull();
    expect(signal!.aborted).toBe(true);
  });
  it('leaves no timer behind after an answer in time', async () => {
    vi.useFakeTimers();
    const post = makePost(async () => reply(201, async () => ({ a: 1 })));
    expect(await post('/p', {})).toEqual({ status: 201, body: { a: 1 }, ended: false });
    expect(vi.getTimerCount()).toBe(0);
  });
  it('marks a 403 as ended', async () => {
    const post = makePost(async () => reply(403, async () => ({ refused: 'origin' })));
    expect(await post('/p', {})).toEqual({ status: 403, body: { refused: 'origin' }, ended: true });
  });
  it('gives body null when the body is not JSON', async () => {
    const post = makePost(async () =>
      reply(201, async () => {
        throw new SyntaxError('bad');
      }),
    );
    expect(await post('/p', {})).toEqual({ status: 201, body: null, ended: false });
  });
});

describe('prepareRegistration', () => {
  it('asks the challenge route with an empty body', async () => {
    const { post, sent } = fakePost(good());
    await prepareRegistration(post);
    expect(sent).toEqual([{ path: '/api/register/challenge', body: {} }]);
  });
  it('takes the good shape, frozen', async () => {
    const { post } = fakePost(good());
    const before = Date.now();
    const got = await prepareRegistration(post);
    expect(got).toEqual({ challenge: bytes(32), rpId: HOST, userId: bytes(16, 9), at: expect.any(Number) });
    const r = got as { challenge: Uint8Array; userId: Uint8Array; at: number };
    expect(r.challenge).toBeInstanceOf(Uint8Array);
    expect(r.userId).toBeInstanceOf(Uint8Array);
    expect(r.at).toBeGreaterThanOrEqual(before);
    expect(r.at).toBeLessThanOrEqual(Date.now());
    expect(Object.isFrozen(got)).toBe(true);
  });
  it.each([
    ['a 1-byte userId', 1],
    ['a 64-byte userId', 64],
  ])('takes %s', async (_n, len) => {
    const got = await prepareRegistration(fakePost(good({ userId: base64urlEncode(bytes(len, 4)) })).post);
    expect(got).toEqual({ challenge: bytes(32), rpId: HOST, userId: bytes(len, 4), at: expect.any(Number) });
  });
  it('refuses an rpId of 254 characters made of valid labels', async () => {
    const rpId = ['a'.repeat(63), 'a'.repeat(63), 'a'.repeat(63), 'a'.repeat(58), 'com'].join('.');
    expect(rpId).toHaveLength(254);
    expect(await prepareRegistration(fakePost(good({ rpId })).post)).toEqual({ error: 'refused' });
    expect(await prepareRegistration(fakePost(good({ rpId: rpId.slice(0, 253).replace(/\.$/, '') })).post)).not.toEqual({ error: 'refused' });
  });
  it("carries the settings' host pattern exactly", () => {
    const pick = (f: string) => /\bHOST_RE\s*=\s*(\/\^[^\n]*\$\/[a-z]*);/.exec(readFileSync(new URL(f, import.meta.url), 'utf8'))?.[1];
    const theirs = pick('../src/settings.ts');
    expect(theirs).toBeTruthy();
    expect(pick('../public/app/register.js')).toBe(theirs);
  });
  it.each([
    ['a post resolving undefined', undefined],
    ['a post resolving a string', 'x'],
  ])('is refused, not thrown, for %s (an answer not of the shape)', async (_n, answer) => {
    const post = async () => answer as never;
    expect(await prepareRegistration(post)).toEqual({ error: 'refused' });
  });
  it.each([
    ['a 31-byte challenge', good({ challenge: base64urlEncode(bytes(31)) })],
    ['a 33-byte challenge', good({ challenge: base64urlEncode(bytes(33)) })],
    ['a challenge that is not base64url', good({ challenge: '!!' })],
    ['an upper-case rpId', good({ rpId: 'Dash.example.test' })],
    ['a one-label rpId', good({ rpId: 'x' })],
    ['a non-string rpId', good({ rpId: 5 })],
    ['a 65-byte userId', good({ userId: base64urlEncode(bytes(65)) })],
    ['an empty userId', good({ userId: '' })],
    ['a missing challenge', { ...good(), body: { rpId: HOST, userId: base64urlEncode(bytes(16)) } }],
    ['a missing rpId', { ...good(), body: { challenge: base64urlEncode(bytes(32)), userId: base64urlEncode(bytes(16)) } }],
    ['a missing userId', { ...good(), body: { challenge: base64urlEncode(bytes(32)), rpId: HOST } }],
    ['a body that is not an object', { ...good(), body: 'x' }],
    ['a null body', { ...good(), body: null }],
    ['a 404', { status: 404, ended: false, body: null }],
    ['a 409', { status: 409, ended: false, body: { error: 'no challenge' } }],
    ['a 200 with the good body', { ...good(), status: 200 }],
  ])('refuses %s', async (_name, answer) => {
    expect(await prepareRegistration(fakePost(answer).post)).toEqual({ error: 'refused' });
  });
  it('gives unreachable for null', async () => {
    expect(await prepareRegistration(fakePost(null).post)).toEqual({ error: 'unreachable' });
  });
  it('gives signed-out for an ended sign-in', async () => {
    expect(await prepareRegistration(fakePost({ status: 403, ended: true, body: null }).post)).toEqual({ error: 'signed-out' });
  });
  it('never rejects when the post rejects', async () => {
    const post = async () => {
      throw new Error('boom');
    };
    expect(await prepareRegistration(post)).toEqual({ error: 'unreachable' });
  });
  it('keeps a prepared challenge for 480 seconds', () => {
    expect(REG_PREPARED_MAX_MS).toBe(480_000);
  });
});

describe('register', () => {
  it('the prompt follows the tap: create is called before the click returns', async () => {
    const { fake } = await makeFake();
    const { post } = fakePost({ status: 201, ended: false, body: { fingerprint: 'abcdefghijklmnopqrst' } });
    const target = document.createElement('button');
    let result: Promise<unknown> | undefined;
    click(target, () => {
      result = register(prepared(), fake, post);
    });
    expect(fake.calls[0]).toEqual({ method: 'create', sync: true });
    await result;
  });

  it('create is asked exactly the one kind of key', async () => {
    const seen: unknown[] = [];
    const credentials = {
      create: async (o: unknown) => {
        seen.push(o);
        return null;
      },
    };
    const p = prepared();
    await register(p, credentials, fakePost(null).post);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual({
      publicKey: {
        challenge: p.challenge,
        rp: { id: HOST, name: HOST },
        user: { id: p.userId, name: 'owner', displayName: 'owner' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
        attestation: 'none',
      },
    });
    const pk = (seen[0] as { publicKey: Record<string, unknown> }).publicKey;
    expect(Object.keys(pk).sort()).toEqual(['attestation', 'authenticatorSelection', 'challenge', 'pubKeyCredParams', 'rp', 'user']);
    expect(Object.keys(seen[0] as object)).toEqual(['publicKey']);
    expect(Array.from(pk.challenge as Uint8Array)).toEqual(Array.from(p.challenge));
    expect(Array.from((pk.user as { id: Uint8Array }).id)).toEqual(Array.from(p.userId));
  });

  it('a good registration posts the three fields and gives the fingerprint', async () => {
    const { key, fake } = await makeFake();
    const direct = await fake.create({ publicKey: { challenge: bytes(32, 3) } });
    const { post, sent } = fakePost({ status: 201, ended: false, body: { fingerprint: 'abcdefghijklmnopqrst' } });
    const got = await register(prepared(), fake, post);
    expect(got).toEqual({ fingerprint: 'abcdefghijklmnopqrst' });
    expect(sent).toHaveLength(1);
    expect(sent[0].path).toBe('/api/register');
    const body = sent[0].body as Record<string, string>;
    expect(Object.keys(body).sort()).toEqual(['attestationObject', 'clientDataJSON', 'spki']);
    expect(body.attestationObject).toBe(base64urlEncode(new Uint8Array(direct.response.attestationObject)));
    expect(body.clientDataJSON).toBe(base64urlEncode(new Uint8Array(direct.response.clientDataJSON)));
    expect(body.spki).toBe(base64urlEncode(key.spki));
  });

  it('sends spki null when the key is withheld', async () => {
    const { fake } = await makeFake({ withholdPublicKey: true });
    const { post, sent } = fakePost({ status: 201, ended: false, body: { fingerprint: 'abcdefghijklmnopqrst' } });
    expect(await register(prepared(), fake, post)).toEqual({ fingerprint: 'abcdefghijklmnopqrst' });
    expect((sent[0].body as { spki: unknown }).spki).toBeNull();
  });

  it('sends spki null when getPublicKey throws or gives null', async () => {
    for (const getPublicKey of [
      () => {
        throw new Error('no');
      },
      () => null,
    ]) {
      const credentials = {
        create: async () => ({ response: { clientDataJSON: bytes(4, 1).buffer, attestationObject: bytes(5, 2), getPublicKey } }),
      };
      const { post, sent } = fakePost({ status: 201, ended: false, body: { fingerprint: 'abcdefghijklmnopqrst' } });
      await register(prepared(), credentials, post);
      expect(sent[0].body).toEqual({ clientDataJSON: base64urlEncode(bytes(4, 1)), attestationObject: base64urlEncode(bytes(5, 2)), spki: null });
    }
  });

  describe('each failure has its word', () => {
    const okCred = async () => (await makeFake()).fake;
    const ans = (status: number, body: unknown = null, ended = false): Answer => ({ status, body, ended });
    it('a NotAllowedError is dismissed', async () => {
      const credentials = {
        create: async () => {
          throw new DOMException('no', 'NotAllowedError');
        },
      };
      const { post, sent } = fakePost(ans(201));
      expect(await register(prepared(), credentials, post)).toEqual({ error: 'dismissed' });
      expect(sent).toEqual([]);
    });
    it('a TypeError rejection is failed', async () => {
      const credentials = {
        create: async () => {
          throw new TypeError('bad');
        },
      };
      expect(await register(prepared(), credentials, fakePost(ans(201)).post)).toEqual({ error: 'failed' });
    });
    it('a sync throw is failed, not thrown', async () => {
      const credentials = {
        create: () => {
          throw new Error('sync');
        },
      };
      let got: unknown;
      expect(() => {
        got = register(prepared(), credentials, fakePost(ans(201)).post);
      }).not.toThrow();
      expect(await got).toEqual({ error: 'failed' });
    });
    it.each([
      ['no response', {}],
      ['a null result', null],
      ['a response without attestationObject', { response: { clientDataJSON: bytes(3) } }],
      ['a response with a string clientDataJSON', { response: { clientDataJSON: 'x', attestationObject: bytes(3) } }],
    ])('%s is failed', async (_n, result) => {
      const { post, sent } = fakePost(ans(201));
      expect(await register(prepared(), { create: async () => result }, post)).toEqual({ error: 'failed' });
      expect(sent).toEqual([]);
    });
    it.each(['SecurityError', 'InvalidStateError', 'AbortError', 'NotSupportedError'])('a %s DOMException is failed, not dismissed', async (name) => {
      const credentials = {
        create: async () => {
          throw new DOMException('x', name);
        },
      };
      expect(await register(prepared(), credentials, fakePost(ans(201)).post)).toEqual({ error: 'failed' });
    });
    it('a post resolving undefined is refused, not thrown', async () => {
      const post = async () => undefined as never;
      expect(await register(prepared(), await okCred(), post)).toEqual({ error: 'refused' });
    });
    it('a rejection whose name getter throws is failed', async () => {
      const credentials = {
        create: async () => {
          throw Object.defineProperty({}, 'name', {
            get() {
              throw new Error('no');
            },
          });
        },
      };
      expect(await register(prepared(), credentials, fakePost(ans(201)).post)).toEqual({ error: 'failed' });
    });
    it('a result whose response getter throws is failed', async () => {
      const result = Object.defineProperty({}, 'response', {
        get() {
          throw new Error('no');
        },
      });
      const { post, sent } = fakePost(ans(201));
      expect(await register(prepared(), { create: async () => result }, post)).toEqual({ error: 'failed' });
      expect(sent).toEqual([]);
    });
    it('an object only tagged ArrayBuffer is failed', async () => {
      const fake = { [Symbol.toStringTag]: 'ArrayBuffer' };
      const { post, sent } = fakePost(ans(201));
      expect(await register(prepared(), { create: async () => ({ response: { clientDataJSON: fake, attestationObject: bytes(3) } }) }, post)).toEqual({ error: 'failed' });
      expect(await register(prepared(), { create: async () => ({ response: { clientDataJSON: bytes(3), attestationObject: fake } }) }, post)).toEqual({ error: 'failed' });
      expect(sent).toEqual([]);
    });
    it('null from the post is unreachable', async () => {
      expect(await register(prepared(), await okCred(), fakePost(null).post)).toEqual({ error: 'unreachable' });
    });
    it('an ended sign-in is signed-out', async () => {
      expect(await register(prepared(), await okCred(), fakePost(ans(403, null, true)).post)).toEqual({ error: 'signed-out' });
    });
    it('a 409 is no challenge', async () => {
      expect(await register(prepared(), await okCred(), fakePost(ans(409, { error: 'no challenge' })).post)).toEqual({ error: 'no challenge' });
    });
    it.each([
      ['a 422', ans(422, { error: 'x' })],
      ['a 400', ans(400)],
      ['a 500', ans(500)],
      ['a 201 with a markup fingerprint', ans(201, { fingerprint: '<b>' })],
      ['a 201 with no fingerprint', ans(201, {})],
      ['a 201 with a null body', ans(201, null)],
    ])('%s is refused', async (_n, a) => {
      expect(await register(prepared(), await okCred(), fakePost(a).post)).toEqual({ error: 'refused' });
    });
    it('never rejects when the post rejects', async () => {
      const post = async () => {
        throw new Error('boom');
      };
      await expect(register(prepared(), await okCred(), post)).resolves.toEqual({ error: 'unreachable' });
    });
  });
});
