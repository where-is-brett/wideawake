// @vitest-environment happy-dom
// The device key: made non-extractable in the window, kept only in its own IndexedDB database once
// the switch has certified it, signing for callers who never hold it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcryptoVerifyRaw } from '../src/passkey.ts';
import { CERT_TIME_RE, PUBLIC_KEY_RE, RAW_SIGNATURE_RE, base64urlDecode, certJson, verifyRawSignature } from '../public/app/contract.js';
import { DEVICE_DB, deviceKeyDelete, deviceKeyGet, deviceKeyMake, useIdbFactory } from '../public/app/device-key.js';
import { fakeIdb } from './fake-idb.ts';

type Fake = ReturnType<typeof fakeIdb>;
type Record_ = { privateKey: CryptoKey; publicKey: string; from: string };

const FROM = '2026-12-03T10:00:00Z';
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };

/** A fresh fake whose `open` records each name asked for; the swap is made by `useIdbFactory`. */
function spied(): { fake: Fake; opened: string[] } {
  const fake = fakeIdb();
  const opened: string[] = [];
  const open = fake.factory.open.bind(fake.factory);
  fake.factory.open = (name: string, version?: number) => {
    opened.push(name);
    return open(name, version);
  };
  return { fake, opened };
}

function setUp(): { fake: Fake; opened: string[] } {
  const s = spied();
  useIdbFactory(s.fake.factory);
  return s;
}

const stored = (fake: Fake): Record_ | undefined => fake.dump('device')[0] as Record_ | undefined;

/** Put a value straight into the fake's device store, as a stranger to the module would. */
function plant(fake: Fake, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = fake.factory.open(DEVICE_DB, 1);
    req.addEventListener('upgradeneeded', () => req.result.createObjectStore('device'));
    req.addEventListener('success', () => {
      const tx = req.result.transaction('device', 'readwrite');
      tx.addEventListener('complete', () => {
        req.result.close();
        resolve();
      });
      tx.objectStore('device').put(value, 'current');
    });
    req.addEventListener('error', () => reject(new Error('plant failed')));
  });
}

beforeEach(() => {
  useIdbFactory(null);
});
afterEach(() => {
  useIdbFactory(null);
  vi.unstubAllGlobals();
});

describe('the device key', () => {
  it('the device key is not extractable (section 12)', async () => {
    const { fake } = setUp();
    const made = await deviceKeyMake();
    expect(await made?.keep(FROM)).toBe(true);
    const rec = stored(fake);
    expect(rec).toBeDefined();
    expect(rec?.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('pkcs8', rec!.privateKey)).rejects.toMatchObject({ name: 'InvalidAccessError' });
  });

  it('its public half is 65 bytes, 0x04 first, as base64url of 87 characters', async () => {
    setUp();
    const made = await deviceKeyMake();
    expect(made).not.toBeNull();
    expect(made!.publicKey).toMatch(PUBLIC_KEY_RE);
    expect(made!.publicKey).toHaveLength(87);
    const bytes = base64urlDecode(made!.publicKey);
    expect(bytes).not.toBeNull();
    expect(bytes!.length).toBe(65);
    expect(bytes![0]).toBe(4);
  });

  it('nothing is stored until keep', async () => {
    const { fake } = setUp();
    const made = await deviceKeyMake();
    expect(made).not.toBeNull();
    expect(await deviceKeyGet()).toBeNull();
    expect(fake.dump('device')).toEqual([]);
    expect(FROM).toMatch(CERT_TIME_RE);
    expect(await made!.keep(FROM)).toBe(true);
    const got = await deviceKeyGet();
    expect(got).not.toBeNull();
    expect(got!.publicKey).toBe(made!.publicKey);
    expect(got!.from).toBe(FROM);
  });

  it('it signs an off certificate that verifies, as 64 bytes', async () => {
    setUp();
    const made = await deviceKeyMake();
    expect(await made?.keep(FROM)).toBe(true);
    const got = await deviceKeyGet();
    expect(got).not.toBeNull();
    const text = certJson({ session: '0'.repeat(26), project: 'demo', mode: 'off', publicKey: got!.publicKey, from: FROM, until: '-' });
    const signature = await got!.sign(text);
    expect(signature).toMatch(RAW_SIGNATURE_RE);
    expect(base64urlDecode(signature)?.length).toBe(64);
    expect(await verifyRawSignature(got!.publicKey, signature, text, webcryptoVerifyRaw)).toBe(true);
    expect(await verifyRawSignature(got!.publicKey, signature, text + ' ', webcryptoVerifyRaw)).toBe(false);
  });

  it('the device key goes only to IndexedDB (section 12)', async () => {
    const { opened } = setUp();
    const fetched = vi.fn(async () => new Response(''));
    vi.stubGlobal('fetch', fetched);
    const made = await deviceKeyMake();
    await made?.keep(FROM);
    const got = await deviceKeyGet();
    await got?.sign('some text');
    await deviceKeyDelete();
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.every((n) => n === DEVICE_DB)).toBe(true);
    expect(fetched).not.toHaveBeenCalled();
    expect(document.cookie).toBe('');
    expect(got).not.toBeNull();
  });

  it('a factory swap between tests leaves no connection behind', async () => {
    const first = spied();
    const second = spied();
    useIdbFactory(first.fake.factory);
    const made = await deviceKeyMake();
    expect(await made?.keep(FROM)).toBe(true);
    const firstOpens = first.opened.length;
    expect(firstOpens).toBeGreaterThan(0);
    useIdbFactory(second.fake.factory);
    expect(await deviceKeyGet()).toBeNull();
    expect(second.opened).toContain(DEVICE_DB);
    expect(first.opened.length).toBe(firstOpens);
  });

  it('keep replaces, delete removes', async () => {
    const { fake } = setUp();
    const a = await deviceKeyMake();
    expect(await a?.keep(FROM)).toBe(true);
    const b = await deviceKeyMake();
    expect(b).not.toBeNull();
    expect(b!.publicKey).not.toBe(a!.publicKey);
    expect(await b!.keep('2026-12-04T10:00:00Z')).toBe(true);
    const got = await deviceKeyGet();
    expect(got?.publicKey).toBe(b!.publicKey);
    expect(got?.from).toBe('2026-12-04T10:00:00Z');
    expect(fake.dump('device')).toHaveLength(1);
    expect(await deviceKeyDelete()).toBe(true);
    expect(await deviceKeyGet()).toBeNull();
  });

  it('get never rejects', async () => {
    const { fake } = setUp();
    await plant(fake, { from: 'x', publicKey: 'short' });
    await expect(deviceKeyGet()).resolves.toBeNull();
    const real = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    await plant(fake, { privateKey: real.privateKey, publicKey: 'B'.repeat(87), from: 'x' });
    await expect(deviceKeyGet()).resolves.toBeNull();
    fake.failNext('open');
    await expect(deviceKeyGet()).resolves.toBeNull();
    const made = await deviceKeyMake();
    expect(made).not.toBeNull();
    fake.failNext('put');
    await expect(made!.keep(FROM)).resolves.toBe(false);
    expect(await made!.keep(FROM)).toBe(true);
  });

  // R21: each condition of the stricter get, alone. The record is otherwise valid (a made key's public half, a good from).
  describe('R21: a stored private key that fails exactly one check gives null', () => {
    const lookAlike = { type: 'private', extractable: false, algorithm: { name: 'ECDSA', namedCurve: 'P-256' }, usages: ['sign'] };
    const cases: [string, () => Promise<unknown>][] = [
      ['the key is extractable', async () => (await crypto.subtle.generateKey(ECDSA, true, ['sign', 'verify']) as CryptoKeyPair).privateKey],
      [
        'the key is not ECDSA',
        async () => (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, false, ['sign']) as CryptoKeyPair).privateKey,
      ],
      ['the key lacks sign (a look-alike, since a real private ECDSA key cannot be made without it)', async () => ({ ...lookAlike, usages: ['verify'] })],
    ];
    it.each(cases)('%s', async (_name, makeKey) => {
      const { fake } = setUp();
      const made = await deviceKeyMake();
      expect(made).not.toBeNull();
      const privateKey = await makeKey();
      await plant(fake, { privateKey, publicKey: made!.publicKey, from: FROM });
      expect(fake.dump('device')).toHaveLength(1);
      await expect(deviceKeyGet()).resolves.toBeNull();
      // The control: the same record with the look-alike that passes every check comes back.
      await plant(fake, { privateKey: lookAlike, publicKey: made!.publicKey, from: FROM });
      const got = await deviceKeyGet();
      expect(got?.publicKey).toBe(made!.publicKey);
    });
  });

  it('callers never hold the private key', async () => {
    setUp();
    const made = await deviceKeyMake();
    expect(made).not.toBeNull();
    expect(await made!.keep(FROM)).toBe(true);
    const got = await deviceKeyGet();
    expect(got).not.toBeNull();
    for (const result of [made!, got!]) {
      expect(Object.keys(result)).not.toContain('privateKey');
      for (const value of Object.values(result)) expect(value instanceof CryptoKey).toBe(false);
    }
  });
});
