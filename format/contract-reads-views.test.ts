import { runInNewContext } from 'node:vm';
import { base64urlEncode, verifyPasskeyOver } from './contract.js';
import { webcryptoSha256, webcryptoVerifyDer } from '../site/src/passkey.ts';
import { madeUpKey, rawToDer, signRaw } from './test-p256.ts';
import type { MadeUpKey } from './test-p256.ts';

const HOST = 'dash.example.test';
const ORIGIN = 'https://dash.example.test';
const web = { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer };

const utf8 = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: ArrayLike<number>[]) => Uint8Array.from(parts.flatMap((p) => Array.from(p)));
const unhex = (h: string) => Uint8Array.from((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const b64 = (b: ArrayBuffer | Uint8Array) => base64urlEncode(new Uint8Array(b));

const CH = Uint8Array.from({ length: 32 }, (_, i) => i);
const CH_TEXT = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
const HAND_AUTH = unhex('d9985d17bf1c33ecda71420a89a3658745f80c30593ef3b04ca16eed102f85d0' + '05' + '00000000');
const HAND_JSON = `{"type":"webauthn.get","challenge":"${CH_TEXT}","origin":"${ORIGIN}","crossOrigin":false}`;

async function signedBy(key: MadeUpKey) {
  const bytes = utf8(HAND_JSON);
  const raw = await signRaw(key, cat(HAND_AUTH, await webcryptoSha256(bytes)));
  return { authenticatorData: b64(HAND_AUTH), clientDataJSON: b64(bytes), signature: b64(rawToDer(raw)) };
}

// Two look-alikes of a byte array whose iterator yields the good bytes: each passes `instanceof Uint8Array`
// but is not a typed array, so a copy made from it is not the bytes it stands for.
function proxyOf(bytes: Uint8Array): Uint8Array {
  return new Proxy(bytes, {
    get(target, prop) {
      if (prop === Symbol.iterator) return function* () { yield* target; };
      return Reflect.get(target, prop, target);
    },
  });
}
function bareOf(bytes: Uint8Array): Uint8Array {
  const o = Object.create(Uint8Array.prototype) as Uint8Array;
  Object.defineProperty(o, Symbol.iterator, { value: function* () { yield* bytes; } });
  return o;
}

describe('a key or a challenge that is not a real byte array is refused', () => {
  test('control: real bytes pass', async () => {
    const key = await madeUpKey();
    expect(await verifyPasskeyOver(await signedBy(key), { hostname: HOST, challenge: CH, spki: key.spki }, web)).toEqual({ ok: true });
  });

  test('a Proxy as the key is refused as key', async () => {
    const key = await madeUpKey();
    const want = { hostname: HOST, challenge: CH, spki: proxyOf(key.spki) };
    expect(await verifyPasskeyOver(await signedBy(key), want, web)).toEqual({ ok: false, reason: 'key' });
  });

  test('an object made from the Uint8Array prototype as the key is refused as key', async () => {
    const key = await madeUpKey();
    const want = { hostname: HOST, challenge: CH, spki: bareOf(key.spki) };
    expect(await verifyPasskeyOver(await signedBy(key), want, web)).toEqual({ ok: false, reason: 'key' });
  });

  test('a Proxy as the challenge is refused as challenge', async () => {
    const key = await madeUpKey();
    const want = { hostname: HOST, challenge: proxyOf(CH), spki: key.spki };
    expect(await verifyPasskeyOver(await signedBy(key), want, web)).toEqual({ ok: false, reason: 'challenge' });
  });

  test('an object made from the Uint8Array prototype as the challenge is refused as challenge', async () => {
    const key = await madeUpKey();
    const want = { hostname: HOST, challenge: bareOf(CH), spki: key.spki };
    expect(await verifyPasskeyOver(await signedBy(key), want, web)).toEqual({ ok: false, reason: 'challenge' });
  });

  // A typed array of another element type, given the Uint8Array prototype: it passes `instanceof` and `isView`,
  // and a copy truncates each element, so only its own tag tells it apart.
  const relabelled = (bytes: Uint8Array): Uint8Array => {
    const wide = Uint16Array.from(bytes, (b) => b + 256);
    Object.setPrototypeOf(wide, Uint8Array.prototype);
    return wide as unknown as Uint8Array;
  };
  test('a Uint16Array given the Uint8Array prototype is refused as the key', async () => {
    const key = await madeUpKey();
    const want = { hostname: HOST, challenge: CH, spki: relabelled(key.spki) };
    expect(await verifyPasskeyOver(await signedBy(key), want, web)).toEqual({ ok: false, reason: 'key' });
  });
  test('a Uint16Array given the Uint8Array prototype is refused as the challenge', async () => {
    const key = await madeUpKey();
    const want = { hostname: HOST, challenge: relabelled(CH), spki: key.spki };
    expect(await verifyPasskeyOver(await signedBy(key), want, web)).toEqual({ ok: false, reason: 'challenge' });
  });
  test('a Uint8Array of another realm is refused as the key, and as the challenge', async () => {
    const key = await madeUpKey();
    const other = (b: Uint8Array) => runInNewContext('new Uint8Array(b)', { b }) as Uint8Array;
    expect(other(CH)).not.toBeInstanceOf(Uint8Array);
    expect(ArrayBuffer.isView(other(CH))).toBe(true);
    expect(await verifyPasskeyOver(await signedBy(key), { hostname: HOST, challenge: CH, spki: other(key.spki) }, web)).toEqual({ ok: false, reason: 'key' });
    expect(await verifyPasskeyOver(await signedBy(key), { hostname: HOST, challenge: other(CH), spki: key.spki }, web)).toEqual({ ok: false, reason: 'challenge' });
  });

  // The same look-alike, now also claiming the tag: an own `Symbol.toStringTag`, or one inherited through a getter.
  const tagged = (bytes: Uint8Array, how: 'own' | 'proto'): Uint8Array => {
    const wide = relabelled(bytes);
    if (how === 'own') {
      Object.defineProperty(wide, Symbol.toStringTag, { value: 'Uint8Array' });
    } else {
      const proto = Object.create(Uint8Array.prototype, { [Symbol.toStringTag]: { get: () => 'Uint8Array' } });
      Object.setPrototypeOf(wide, proto);
    }
    return wide;
  };
  for (const how of ['own', 'proto'] as const) {
    test(`a Uint16Array claiming the Uint8Array tag (${how}) is refused as the key`, async () => {
      const key = await madeUpKey();
      const spoof = tagged(key.spki, how);
      expect(Object.prototype.toString.call(spoof)).toBe('[object Uint8Array]');
      expect(await verifyPasskeyOver(await signedBy(key), { hostname: HOST, challenge: CH, spki: spoof }, web)).toEqual({ ok: false, reason: 'key' });
    });
    test(`a Uint16Array claiming the Uint8Array tag (${how}) is refused as the challenge`, async () => {
      const key = await madeUpKey();
      const spoof = tagged(CH, how);
      expect(Object.prototype.toString.call(spoof)).toBe('[object Uint8Array]');
      expect(await verifyPasskeyOver(await signedBy(key), { hostname: HOST, challenge: spoof, spki: key.spki }, web)).toEqual({ ok: false, reason: 'challenge' });
    });
  }
});
