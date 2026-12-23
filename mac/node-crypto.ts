// Node's verifiers for the shared contract's checks, for what runs on the Mac. Like the Worker's
// helpers, each runs the contract's key rule before any import or verify, and the DER form takes
// exactly the contract's strict DER.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { derToRaw, isP256Spki, rawP256ToSpki } from '../format/contract.js';
import type { Sha256, VerifyDer, VerifyRaw } from '../format/contract.js';

export const nodeSha256: Sha256 = async (bytes) => {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('nodeSha256 takes a Uint8Array');
  return new Uint8Array(createHash('sha256').update(bytes).digest());
};

/** Imports an already checked key and verifies in the given signature encoding. Any throw is false. */
function checkedVerify(spki: Uint8Array, signature: Uint8Array, message: Uint8Array, dsaEncoding: 'der' | 'ieee-p1363'): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(spki), format: 'der', type: 'spki' });
    return verify('sha256', message, { key, dsaEncoding }, signature) === true;
  } catch {
    return false;
  }
}

export const nodeVerifyDer: VerifyDer = async (spki, der, message) => {
  if (!(spki instanceof Uint8Array) || !(der instanceof Uint8Array) || !(message instanceof Uint8Array)) return false;
  if (!isP256Spki(spki)) return false;
  if (derToRaw(der) === null) return false;
  return checkedVerify(spki, der, message, 'der');
};

export const nodeVerifyRaw: VerifyRaw = async (raw65, raw64, message) => {
  if (!(raw65 instanceof Uint8Array) || !(raw64 instanceof Uint8Array) || !(message instanceof Uint8Array)) return false;
  if (raw64.length !== 64) return false;
  const spki = rawP256ToSpki(raw65);
  if (spki === null || !isP256Spki(spki)) return false;
  return checkedVerify(spki, raw64, message, 'ieee-p1363');
};
