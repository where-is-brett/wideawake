// Test helpers only: made-up passkey assertions over made-up keys, also offered to a project's own tests through
// `wideawake/testing`. Our own site and Mac code never import this file.
import { createHash } from 'node:crypto';
import { base64urlEncode } from '../format/contract.js';
import { rawToDer, signRaw } from '../format/test-p256.ts';
import type { MadeUpKey } from '../format/test-p256.ts';

/** The cases of `proveApproval` that fail, by name. `proof.test.ts` runs each; `vectors.test.ts` requires one vector for each, and one `good`. */
export const VECTOR_CASES = [
  'an extra key',
  'a number in params',
  'a number in text',
  'a flipped signature byte',
  'the wrong hostname in pins',
  'a resume signature',
  'another project',
  'an undeclared action',
  'only set to another action',
  'a missing param',
  'an extra param',
  'expectedText gives other lines',
  'expectedText gives null',
  'a textHash not matching the text',
  'expectedText throws',
  'a from beyond the skew',
  'now past the lifetime',
  'a lifetime over 24 hours',
  'used',
  'own is false',
  'now past a shorter pinned lifetime',
  'a from without milliseconds',
  'a from with a signed year',
  'an uppercase textHash',
  'a bad id',
  'a padded base64url signature',
  'user verification off',
] as const;

/** Every failing case `proof.test.ts` runs. The getter case cannot be written to a file, so it is not a vector. */
export const PROOF_CASES = [...VECTOR_CASES, 'a getter among the ten keys'] as const;

/** The vectors that want ok, besides the failing cases: the good approval, and the two edges of time. */
export const OK_VECTORS = ['good', 'good at the skew edge', 'good at the lifetime edge'] as const;

export type VectorCase = (typeof VECTOR_CASES)[number];
export type ProofCase =(typeof PROOF_CASES)[number];

export const nodeSha256 = async (bytes: Uint8Array): Promise<Uint8Array> => new Uint8Array(createHash('sha256').update(bytes).digest());

const utf8 = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: ArrayLike<number>[]) => Uint8Array.from(parts.flatMap((p) => Array.from(p)));

/**
 * An assertion over a 32-byte challenge, as a passkey would give it: the authenticator data holds the hash of the
 * site name, the flags user-present and unlock-check, and a counter; the client data names the challenge and the
 * origin; the signature is a DER signature over the authenticator data then the hash of the client data.
 */
export async function madeUpAssertion(
  challenge: Uint8Array,
  hostname: string,
  key: MadeUpKey,
  flags: number = 0x05,
): Promise<{ authenticatorData: string; clientDataJSON: string; signature: string }> {
  const authData = cat(await nodeSha256(utf8(hostname)), [flags], [0, 0, 0, 1]);
  const clientBytes = utf8(JSON.stringify({ type: 'webauthn.get', challenge: base64urlEncode(challenge), origin: `https://${hostname}`, crossOrigin: false }));
  const raw = await signRaw(key, cat(authData, await nodeSha256(clientBytes)));
  return { authenticatorData: base64urlEncode(authData), clientDataJSON: base64urlEncode(clientBytes), signature: base64urlEncode(rawToDer(raw)) };
}
