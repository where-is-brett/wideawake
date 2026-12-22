// The guard's signing: ECDSA P-256 with SHA-256, raw r||s (64 bytes, low-S) in base64url,
// over the UTF-8 of JSON.stringify of an ordered array of strings, safe integers and arrays of these.
import { createHash, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';

const CURVE = 'prime256v1';
/** The order of the P-256 group. */
export const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const HALF_N = P256_N >> 1n;

function isP256(key: KeyObject): boolean {
  return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === CURVE;
}

function checkField(f: unknown): void {
  if (typeof f === 'string') return;
  if (typeof f === 'number' && Number.isSafeInteger(f)) return;
  if (Array.isArray(f)) {
    f.forEach(checkField);
    return;
  }
  throw new Error('a signed field must be a string, a safe integer or an array of these');
}

/** The bytes that are signed for an ordered array of fields. Throws on any other kind of value. */
export function signedBytes(fields: unknown[]): Buffer {
  checkField(fields);
  return Buffer.from(JSON.stringify(fields), 'utf8');
}

const toBig = (b: Buffer) => BigInt('0x' + b.toString('hex'));
const to32 = (n: bigint) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex');

/** Signs the fields, always with the low-S form. Throws when the key is not a P-256 private key. */
export function signBytes(key: KeyObject, fields: unknown[]): string {
  if (key.type !== 'private' || !isP256(key)) throw new Error('signing key must be a P-256 private key');
  const raw = sign('sha256', signedBytes(fields), { key, dsaEncoding: 'ieee-p1363' });
  const s = toBig(raw.subarray(32));
  if (s <= HALF_N) return raw.toString('base64url');
  return Buffer.concat([raw.subarray(0, 32), to32(P256_N - s)]).toString('base64url');
}

/** True only for a canonical base64url, 64-byte, low-S signature that verifies. Never throws. */
export function verifyBytes(pub: KeyObject, fields: unknown[], sig: string): boolean {
  try {
    if (typeof sig !== 'string' || pub.type !== 'public' || !isP256(pub)) return false;
    const raw = Buffer.from(sig, 'base64url');
    if (raw.length !== 64 || raw.toString('base64url') !== sig) return false;
    if (toBig(raw.subarray(32)) > HALF_N) return false;
    return verify('sha256', signedBytes(fields), { key: pub, dsaEncoding: 'ieee-p1363' }, raw);
  } catch {
    return false;
  }
}

/** Lowercase hex SHA-256 of the public key's SPKI DER. */
export function fingerprint(pub: KeyObject): string {
  return createHash('sha256').update(pub.export({ type: 'spki', format: 'der' })).digest('hex');
}

/** Lowercase hex SHA-256 of the signed bytes of the fields. */
export function hashFields(fields: unknown[]): string {
  return createHash('sha256').update(signedBytes(fields)).digest('hex');
}

/** A fresh made-up key pair, in memory. For tests only. */
export function testKeyPair(): { privateKey: KeyObject; publicKey: KeyObject } {
  return generateKeyPairSync('ec', { namedCurve: CURVE });
}
