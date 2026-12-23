// Test helpers only: made-up P-256 keys and signatures, also offered to a project's own tests through
// `wideawake/testing`. Our own site and Mac code never import this file. No private key made here is ever written
// to a file by this repository.
import { createPublicKey, verify as nodeVerify } from 'node:crypto';
import { isP256Spki, rawP256ToSpki } from './contract.js';

export type MadeUpKey = { privateKey: CryptoKey; publicKey: CryptoKey; raw65: Uint8Array; spki: Uint8Array };
export type SignForm = 'r-short' | 's-short' | 'r-padded' | 's-padded';

const bs = (b: Uint8Array) => b as BufferSource;

/** A fresh made-up key, held in memory only. */
export async function madeUpKey(): Promise<MadeUpKey> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const raw65 = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  return { privateKey: pair.privateKey, publicKey: pair.publicKey, raw65, spki };
}

/** A raw 64-byte r then s over the bytes, from WebCrypto. */
export async function signRaw(key: MadeUpKey, bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key.privateKey, bs(bytes)));
}

function derInt(n: Uint8Array): Uint8Array {
  let i = 0;
  while (i < n.length - 1 && n[i] === 0) i++;
  let v = n.subarray(i);
  if (v[0] >= 0x80) v = Uint8Array.from([0, ...v]);
  return Uint8Array.from([0x02, v.length, ...v]);
}

/** Minimal DER of a raw 64-byte signature. */
export function rawToDer(raw64: Uint8Array): Uint8Array {
  const r = derInt(raw64.subarray(0, 32));
  const s = derInt(raw64.subarray(32, 64));
  return Uint8Array.from([0x30, r.length + s.length, ...r, ...s]);
}

/** Whether the minimal DER has the shape: a number shorter than 32 bytes, or a 33-byte number with its leading 00. */
export function formOf(der: Uint8Array, form: SignForm): boolean {
  const lr = der[3];
  const sTag = 4 + lr;
  const [len, lead] = form.startsWith('r') ? [lr, der[4]] : [der[sTag + 1], der[sTag + 2]];
  return form.endsWith('short') ? len < 32 : len === 33 && lead === 0;
}

/** Sign fresh random messages until the DER has the asked shape (a short number, or a 33-byte number with its leading zero). */
export async function signUntil(key: MadeUpKey, form: SignForm): Promise<{ message: Uint8Array; der: Uint8Array; raw: Uint8Array }> {
  for (let i = 0; i < 5000; i++) {
    const message = crypto.getRandomValues(new Uint8Array(24));
    const raw = await signRaw(key, message);
    const der = rawToDer(raw);
    if (formOf(der, form)) return { message, der, raw };
  }
  throw new Error(`no signature of form ${form} in 5000 tries`);
}

function nodeKey(spki: Uint8Array) {
  return createPublicKey({ key: Buffer.from(spki), format: 'der', type: 'spki' });
}

/** Test-only copy of the library's Node check of a DER signature. */
export async function nodeVerifyDerForTest(spki: Uint8Array, der: Uint8Array, message: Uint8Array): Promise<boolean> {
  if (!isP256Spki(spki)) return false;
  try {
    return nodeVerify('sha256', message, { key: nodeKey(spki), dsaEncoding: 'der' }, der);
  } catch {
    return false;
  }
}

/** Test-only copy of the library's Node check of a raw 64-byte signature. */
export async function nodeVerifyRawForTest(raw65: Uint8Array, raw64: Uint8Array, message: Uint8Array): Promise<boolean> {
  const spki = rawP256ToSpki(raw65);
  if (spki === null) return false;
  try {
    return nodeVerify('sha256', message, { key: nodeKey(spki), dsaEncoding: 'ieee-p1363' }, raw64);
  } catch {
    return false;
  }
}
