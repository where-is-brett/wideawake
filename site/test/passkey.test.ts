import { ANSWER_ID_RE, derToRaw } from '../../format/contract.js';
import { madeUpKey, nodeVerifyDerForTest, nodeVerifyRawForTest, rawToDer, signRaw, signUntil } from '../../format/test-p256.ts';
import type { SignForm } from '../../format/test-p256.ts';
import { newId, webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';

const FORMS: SignForm[] = ['r-short', 's-short', 'r-padded', 's-padded'];
const utf8 = (s: string) => new TextEncoder().encode(s);
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

test('webcryptoVerifyDer agrees with Node on the four forms and on a changed byte', async () => {
  const key = await madeUpKey();
  for (const form of FORMS) {
    const { message, der } = await signUntil(key, form);
    const sTag = 4 + der[3];
    const [len, lead] = form.startsWith('r') ? [der[3], der[4]] : [der[sTag + 1], der[sTag + 2]];
    expect(form.endsWith('short') ? len < 32 : len === 33 && lead === 0, form).toBe(true);
    expect(await webcryptoVerifyDer(key.spki, der, message), form).toBe(true);
    expect(await nodeVerifyDerForTest(key.spki, der, message), form).toBe(true);
    const bad = Uint8Array.from(message);
    bad[3] ^= 1;
    expect(await webcryptoVerifyDer(key.spki, der, bad), form).toBe(false);
    expect(await nodeVerifyDerForTest(key.spki, der, bad), form).toBe(false);
  }
});

test('a made-up raw signature verifies under WebCrypto and Node, and one changed byte fails both', async () => {
  const key = await madeUpKey();
  const message = utf8('hello');
  const sig = await signRaw(key, message);
  expect(await webcryptoVerifyRaw(key.raw65, sig, message)).toBe(true);
  expect(await nodeVerifyRawForTest(key.raw65, sig, message)).toBe(true);
  const bad = Uint8Array.from(sig);
  bad[40] ^= 1;
  expect(await webcryptoVerifyRaw(key.raw65, bad, message)).toBe(false);
  expect(await nodeVerifyRawForTest(key.raw65, bad, message)).toBe(false);
});

test('webcryptoVerifyDer is false for a non-strict DER', async () => {
  const key = await madeUpKey();
  const message = utf8('hello');
  const sig = await signRaw(key, message);
  const der = rawToDer(sig);
  expect(await webcryptoVerifyDer(key.spki, der, message)).toBe(true);
  expect(derToRaw(der)).toEqual(sig);
  expect(await webcryptoVerifyDer(key.spki, Uint8Array.from([...der, 0]), message)).toBe(false);
  expect(await webcryptoVerifyDer(key.spki, new Uint8Array(0), message)).toBe(false);
});

test('a point not on the curve gives false, never a throw', async () => {
  const key = await madeUpKey();
  const message = utf8('hello');
  const sig = await signRaw(key, message);
  const rawBad = Uint8Array.from(key.raw65);
  rawBad[64] ^= 1;
  const spkiBad = Uint8Array.from(key.spki);
  spkiBad[90] ^= 1;
  expect(await webcryptoVerifyDer(spkiBad, rawToDer(sig), message)).toBe(false);
  expect(await webcryptoVerifyRaw(rawBad, sig, message)).toBe(false);
  expect(await webcryptoVerifyRaw(new Uint8Array(3), sig, message)).toBe(false);
  expect(await webcryptoVerifyDer(new Uint8Array(3), rawToDer(sig), message)).toBe(false);
});

test('newId is 26 Crockford characters and does not repeat', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 1000; i++) {
    const id = newId();
    expect(id).toMatch(ANSWER_ID_RE);
    seen.add(id);
  }
  expect(seen.size).toBe(1000);
  // every position is random, not only the first few bits' worth
  for (let i = 0; i < 26; i++) {
    const chars = new Set([...seen].map((id) => id[i]));
    expect(chars.size, `position ${i}`).toBeGreaterThanOrEqual(16);
  }
});

test('webcryptoSha256 of abc is the known digest, as a Uint8Array', async () => {
  const d = await webcryptoSha256(utf8('abc'));
  expect(d).toBeInstanceOf(Uint8Array);
  expect(hex(d)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

// Keys that WebCrypto parses but that are not the one uncompressed form. Each is a key the
// genuine private key signs for, so only the key rule refuses it.
function oddKeys(raw65: Uint8Array, spki: Uint8Array) {
  const x = raw65.subarray(1, 33);
  const odd = raw65[64] & 1;
  const header = spki.subarray(0, 26);
  const compressedPoint = Uint8Array.from([0x02 + odd, ...x]);
  const compressedHeader = Uint8Array.from(header);
  compressedHeader[1] = 0x39;
  compressedHeader[24] = 0x22;
  const hybridPoint = Uint8Array.from(raw65);
  hybridPoint[0] = 0x06 + odd;
  const badHeader = Uint8Array.from(spki);
  badHeader[0] ^= 1;
  const badOid = Uint8Array.from(spki);
  badOid[8] ^= 1;
  const wrongPointByte = Uint8Array.from(spki);
  wrongPointByte[26] = 0x00;
  const raws: [string, Uint8Array][] = [
    ['compressed point', compressedPoint],
    ['hybrid point', hybridPoint],
    ['first byte 00', Uint8Array.from([0, ...raw65.subarray(1)])],
    ['64 bytes', raw65.subarray(0, 64)],
    ['66 bytes', Uint8Array.from([...raw65, 0])],
    ['empty', new Uint8Array(0)],
  ];
  const spkis: [string, Uint8Array][] = [
    ['compressed point', Uint8Array.from([...compressedHeader, ...compressedPoint])],
    ['hybrid point', Uint8Array.from([...spki.subarray(0, 26), ...hybridPoint])],
    ['wrong header', badHeader],
    ['wrong curve bytes', badOid],
    ['point byte 00', wrongPointByte],
    ['trailing byte', Uint8Array.from([...spki, 0])],
    ['short by one', spki.subarray(0, 90)],
    ['empty', new Uint8Array(0)],
  ];
  return { raws, spkis };
}

test('the helpers refuse a key that is not the one uncompressed form, through WebCrypto and Node', async () => {
  const key = await madeUpKey();
  const message = utf8('hello');
  const sig = await signRaw(key, message);
  const der = rawToDer(sig);
  // the genuine key verifies, in every helper
  expect(await webcryptoVerifyRaw(key.raw65, sig, message)).toBe(true);
  expect(await webcryptoVerifyDer(key.spki, der, message)).toBe(true);
  expect(await nodeVerifyRawForTest(key.raw65, sig, message)).toBe(true);
  expect(await nodeVerifyDerForTest(key.spki, der, message)).toBe(true);
  // the checks run before any import, so a spy on importKey is never reached
  const real = crypto.subtle.importKey.bind(crypto.subtle);
  let imports = 0;
  const spy = vi.spyOn(crypto.subtle, 'importKey').mockImplementation(((...a: Parameters<typeof real>) => {
    imports++;
    return real(...a);
  }) as typeof crypto.subtle.importKey);
  try {
    const { raws, spkis } = oddKeys(key.raw65, key.spki);
    for (const [name, k] of raws) {
      expect(await webcryptoVerifyRaw(k, sig, message), `webcrypto raw ${name}`).toBe(false);
      expect(await nodeVerifyRawForTest(k, sig, message), `node raw ${name}`).toBe(false);
    }
    for (const [name, k] of spkis) {
      expect(await webcryptoVerifyDer(k, der, message), `webcrypto der ${name}`).toBe(false);
      expect(await nodeVerifyDerForTest(k, der, message), `node der ${name}`).toBe(false);
    }
    expect(imports).toBe(0);
  } finally {
    spy.mockRestore();
  }
});
