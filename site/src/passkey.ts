// The Worker's WebCrypto helpers for the shared contract's checks.
import { derToRaw, isP256Spki, rawP256ToSpki } from '../../format/contract.js';
import type { Sha256, VerifyDer, VerifyRaw } from '../../format/contract.js';

const P256 = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SHA256_ECDSA = { name: 'ECDSA', hash: 'SHA-256' } as const;
const bs = (b: Uint8Array) => b as BufferSource;

export const webcryptoSha256: Sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bs(bytes)));

export const webcryptoVerifyDer: VerifyDer = async (spki, der, message) => {
  if (!isP256Spki(spki)) return false;
  const raw = derToRaw(der);
  if (raw === null) return false;
  try {
    const key = await crypto.subtle.importKey('spki', bs(spki), P256, false, ['verify']);
    return await crypto.subtle.verify(SHA256_ECDSA, key, bs(raw), bs(message));
  } catch {
    return false;
  }
};

export const webcryptoVerifyRaw: VerifyRaw = async (rawPublicKey, rawSignature, message) => {
  if (rawP256ToSpki(rawPublicKey) === null) return false;
  try {
    const key = await crypto.subtle.importKey('raw', bs(rawPublicKey), P256, false, ['verify']);
    return await crypto.subtle.verify(SHA256_ECDSA, key, bs(rawSignature), bs(message));
  } catch {
    return false;
  }
};

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A fresh id: 26 characters of Crockford base 32, from 130 random bits. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(17));
  let acc = 0;
  let bits = 0;
  let out = '';
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5 && out.length < 26) {
      out += CROCKFORD[(acc >> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  return out;
}
