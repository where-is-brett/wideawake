import { derToRaw, rawP256ToSpki, verifyRawSignature, base64urlEncode } from './contract.js';
import { webcryptoVerifyDer } from '../site/src/passkey.ts';
import { madeUpKey, nodeVerifyDerForTest, nodeVerifyRawForTest, rawToDer, signRaw, signUntil } from './test-p256.ts';
import type { MadeUpKey, SignForm } from './test-p256.ts';
import type { VerifyRaw } from './contract.js';

const FORMS: SignForm[] = ['r-short', 's-short', 'r-padded', 's-padded'];
const N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');

const utf8 = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: ArrayLike<number>[]) => Uint8Array.from(parts.flatMap((p) => Array.from(p)));
const int = (v: number[]) => [0x02, v.length, ...v];
const seq = (...parts: number[][]) => {
  const body = parts.flat();
  return Uint8Array.from([0x30, body.length, ...body]);
};
const toBig = (b: Uint8Array) => BigInt('0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''));
const to32 = (n: bigint) => Uint8Array.from((n.toString(16).padStart(64, '0').match(/../g) ?? []).map((x) => parseInt(x, 16)));
const webVerifyRaw = async (key: MadeUpKey, raw: Uint8Array, message: Uint8Array) =>
  crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key.publicKey, raw as BufferSource, message as BufferSource);

/** Whether a DER signature has the asked shape: a number shorter than 32 bytes, or 33 bytes with its leading 00. */
function hasForm(der: Uint8Array, form: SignForm): boolean {
  const lr = der[3];
  const sTag = 4 + lr;
  const ls = der[sTag + 1];
  const [len, lead] = form.startsWith('r') ? [lr, der[4]] : [ls, der[sTag + 2]];
  return form.endsWith('short') ? len < 32 : len === 33 && lead === 0;
}

/** A genuine signature whose r and s both start below 0x80 and are the full 32 bytes. */
async function plainSignature(key: MadeUpKey) {
  for (let i = 0; i < 5000; i++) {
    const message = crypto.getRandomValues(new Uint8Array(24));
    const raw = await signRaw(key, message);
    if (raw[0] >= 0x01 && raw[0] < 0x80 && raw[32] >= 0x01 && raw[32] < 0x80) return { message, raw };
  }
  throw new Error('no plain signature');
}

test('derToRaw takes strict DER', async () => {
  const key = await madeUpKey();
  for (const form of FORMS) {
    const { der, raw } = await signUntil(key, form);
    expect(hasForm(der, form), form).toBe(true);
    expect(derToRaw(der)).toEqual(raw);
  }
  const { message, raw } = await plainSignature(key);
  const r = Array.from(raw.subarray(0, 32));
  const s = Array.from(raw.subarray(32));
  const good = seq(int(r), int(s));
  expect(derToRaw(good)).toEqual(raw);
  expect(await nodeVerifyDerForTest(key.spki, good, message)).toBe(true);
  expect(await webcryptoVerifyDer(key.spki, good, message)).toBe(true);

  const refused: [string, Uint8Array][] = [
    ['non-minimal leading zero', seq(int([0, ...r]), int(s))],
    ['negative number', seq(int([0x80, ...r.slice(1)]), int(s))],
    ['trailing bytes', cat(good, [0, 0])],
    ['one trailing byte', cat(good, [0])],
    ['wrong outer length (long)', Uint8Array.from([good[0], good[1] + 1, ...good.slice(2)])],
    ['wrong outer length (short)', Uint8Array.from([good[0], good[1] - 1, ...good.slice(2)])],
    ['third INTEGER', seq(int(r), int(s), int([1]))],
    ['r of zero', seq(int([0]), int(s))],
    ['s of zero', seq(int(r), int([0]))],
    ['34-byte number', seq(int([0, 0x80, ...r]), int(s))],
    ['empty input', new Uint8Array(0)],
    ['long-form outer length', Uint8Array.from([0x30, 0x81, good.length - 2, ...good.slice(2)])],
    ['inner tag other than 02 (r)', seq([0x03, r.length, ...r], int(s))],
    ['inner tag other than 02 (s)', seq(int(r), [0x04, s.length, ...s])],
    ['zero-length INTEGER (r)', seq([0x02, 0x00], int(s))],
    ['zero-length INTEGER (s)', seq(int(r), [0x02, 0x00])],
    ['33-byte number whose first byte is not 00', seq(int([0x01, ...r]), int(s))],
    ['inner length past the SEQUENCE', Uint8Array.from([0x30, good[1], 0x02, 0x7f, ...good.slice(3)])],
    ['SEQUENCE shorter than declared', good.slice(0, good.length - 1)],
    ['one stray byte inside after s', Uint8Array.from([0x30, good[1] + 1, ...good.slice(2), 0x00])],
    ['long-form inner length', Uint8Array.from([0x30, good[1] + 1, 0x02, 0x81, r.length, ...r, 0x02, s.length, ...s])],
    ['only a tag', Uint8Array.from([0x30])],
    ['wrong outer tag', Uint8Array.from([0x31, ...good.slice(1)])],
  ];
  for (const [name, bytes] of refused) {
    expect(derToRaw(bytes), name).toBeNull();
    expect(await nodeVerifyDerForTest(key.spki, bytes, message), `node ${name}`).toBe(false);
    expect(await webcryptoVerifyDer(key.spki, bytes, message), `webcrypto ${name}`).toBe(false);
  }
});

test('Node refuses what derToRaw refuses', async () => {
  const key = await madeUpKey();
  const { message, raw } = await plainSignature(key);
  const r = Array.from(raw.subarray(0, 32));
  const s = Array.from(raw.subarray(32));
  const good = seq(int(r), int(s));
  expect(await nodeVerifyDerForTest(key.spki, good, message)).toBe(true);
  expect(await webcryptoVerifyDer(key.spki, good, message)).toBe(true);
  const forms: [string, Uint8Array][] = [
    ['non-minimal zero', seq(int([0, ...r]), int(s))],
    ['long-form length', Uint8Array.from([0x30, 0x81, good.length - 2, ...good.slice(2)])],
    ['trailing byte', cat(good, [0])],
    ['stray byte inside', Uint8Array.from([0x30, good[1] + 1, ...good.slice(2), 0x00])],
  ];
  for (const [name, der] of forms) {
    expect(derToRaw(der), name).toBeNull();
    expect(await nodeVerifyDerForTest(key.spki, der, message), `node ${name}`).toBe(false);
    expect(await webcryptoVerifyDer(key.spki, der, message), `webcrypto ${name}`).toBe(false);
  }
});

test('high S is taken, by design (a stated choice)', async () => {
  const key = await madeUpKey();
  const message = utf8('a made-up message');
  const raw = await signRaw(key, message);
  const flipped = Uint8Array.from([...raw.subarray(0, 32), ...to32(N - toBig(raw.subarray(32)))]);
  for (const sig of [raw, flipped]) {
    expect(await webVerifyRaw(key, sig, message)).toBe(true);
    expect(await nodeVerifyRawForTest(key.raw65, sig, message)).toBe(true);
    expect(await nodeVerifyDerForTest(key.spki, rawToDer(sig), message)).toBe(true);
    expect(await webcryptoVerifyDer(key.spki, rawToDer(sig), message)).toBe(true);
  }
  expect(flipped).not.toEqual(raw);
});

test('rawP256ToSpki', async () => {
  const key = await madeUpKey();
  expect(rawP256ToSpki(key.raw65)).toEqual(key.spki);
  expect(rawP256ToSpki(key.raw65)?.length).toBe(91);
  expect(rawP256ToSpki(key.raw65.subarray(0, 64))).toBeNull();
  for (const first of [0x02, 0x03, 0x06, 0x07, 0x00]) {
    const b = Uint8Array.from(key.raw65);
    b[0] = first;
    expect(rawP256ToSpki(b), `first byte ${first}`).toBeNull();
  }
  const compressed = new Uint8Array(33);
  compressed[0] = 0x02;
  expect(rawP256ToSpki(compressed)).toBeNull();
  expect(rawP256ToSpki(Uint8Array.from([...key.raw65, 0]))).toBeNull();
  expect(rawP256ToSpki(new Uint8Array(0))).toBeNull();
});

test('verifyRawSignature', async () => {
  const key = await madeUpKey();
  const sig = await signRaw(key, utf8('hello'));
  const pub = base64urlEncode(key.raw65);
  const sigText = base64urlEncode(sig);
  expect(pub).toHaveLength(87);
  expect(sigText).toHaveLength(86);
  expect(await verifyRawSignature(pub, sigText, 'hello', nodeVerifyRawForTest)).toBe(true);
  expect(await verifyRawSignature(pub, sigText, 'hellp', nodeVerifyRawForTest)).toBe(false);
  const changed = Uint8Array.from(sig);
  changed[10] ^= 1;
  expect(await verifyRawSignature(pub, base64urlEncode(changed), 'hello', nodeVerifyRawForTest)).toBe(false);
  expect(await verifyRawSignature(pub.slice(0, 86), sigText, 'hello', nodeVerifyRawForTest)).toBe(false);
  expect(await verifyRawSignature(pub, sigText.slice(0, 84) + '==', 'hello', nodeVerifyRawForTest)).toBe(false);
  // a shape that is off never reaches the verifier
  let calls = 0;
  const spy: VerifyRaw = async () => {
    calls++;
    return true;
  };
  const withSig = (k: string, sg: string, m: string = 'hello') => verifyRawSignature(k, sg, m, spy);
  expect(await withSig(pub, sigText)).toBe(true);
  expect(calls).toBe(1);
  calls = 0;
  const hybrid = Uint8Array.from(key.raw65);
  hybrid[0] = 0x06;
  const compressed = Uint8Array.from(key.raw65);
  compressed[0] = 0x02;
  const shapes: [string, string, string][] = [
    ['hybrid point', base64urlEncode(hybrid), sigText],
    ['compressed first byte', base64urlEncode(compressed), sigText],
    ['key of 86 characters', pub.slice(0, 86), sigText],
    ['key of 88 characters', pub + 'A', sigText],
    ['key holding =', pub.slice(0, 86) + '=', sigText],
    ['key outside the alphabet', pub.slice(0, 86) + '+', sigText],
    ['signature of 85 characters', pub, sigText.slice(0, 85)],
    ['signature of 87 characters', pub, sigText + 'A'],
    ['signature holding =', pub, sigText.slice(0, 84) + '=='],
    ['empty key', '', sigText],
    ['empty signature', pub, ''],
  ];
  for (const [name, k, sg] of shapes) expect(await withSig(k, sg), name).toBe(false);
  // not strings at all
  expect(await verifyRawSignature(5 as unknown as string, sigText, 'hello', spy)).toBe(false);
  expect(await verifyRawSignature(pub, null as unknown as string, 'hello', spy)).toBe(false);
  expect(await verifyRawSignature(pub, sigText, undefined as unknown as string, spy)).toBe(false);
  expect(await verifyRawSignature(pub, sigText, { length: 5 } as unknown as string, spy)).toBe(false);
  // a message that is not well formed (a lone surrogate) is not signed as U+FFFD
  expect(await withSig(pub, sigText, 'a\uD800b')).toBe(false);
  expect(await withSig(pub, sigText, '\uDC00')).toBe(false);
  expect(await withSig(pub, sigText, 'a\uD800')).toBe(false);
  expect(await withSig(pub, sigText, '\uD83D\uDE00')).toBe(true);
  expect(calls).toBe(1);
  // only a true from the verifier counts
  calls = 0;
  expect(await verifyRawSignature(pub, sigText, 'hello', (async () => 1) as unknown as VerifyRaw)).toBe(false);
  expect(await verifyRawSignature(pub, sigText, 'hello', (async () => 'true') as unknown as VerifyRaw)).toBe(false);
  expect(await verifyRawSignature(pub, sigText, 'hello', (async () => undefined) as unknown as VerifyRaw)).toBe(false);
  // a throw, or a rejection, is false
  expect(await verifyRawSignature(pub, sigText, 'hello', async () => { throw new Error('boom'); })).toBe(false);
  expect(await verifyRawSignature(pub, sigText, 'hello', (() => { throw new Error('boom'); }) as unknown as VerifyRaw)).toBe(false);
});

test('every signature through both', async () => {
  const key = await madeUpKey();
  for (const form of FORMS) {
    const { message, der } = await signUntil(key, form);
    expect(hasForm(der, form), form).toBe(true);
    const raw = derToRaw(der);
    expect(raw, form).not.toBeNull();
    expect(await nodeVerifyDerForTest(key.spki, der, message), `${form} node der`).toBe(true);
    expect(await webVerifyRaw(key, raw as Uint8Array, message), `${form} webcrypto`).toBe(true);
    expect(await nodeVerifyRawForTest(key.raw65, raw as Uint8Array, message), `${form} node raw`).toBe(true);
    const bad = Uint8Array.from(message);
    bad[0] ^= 1;
    expect(await nodeVerifyDerForTest(key.spki, der, bad), `${form} bad node der`).toBe(false);
    expect(await webVerifyRaw(key, raw as Uint8Array, bad), `${form} bad webcrypto`).toBe(false);
    expect(await nodeVerifyRawForTest(key.raw65, raw as Uint8Array, bad), `${form} bad node raw`).toBe(false);
  }
});
