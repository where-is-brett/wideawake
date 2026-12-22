// @ts-check
// The page's registration calls: ask the challenge ahead, then create the key on the tap.

import { FINGERPRINT_RE, base64urlDecode, base64urlEncode } from './contract.js';
import { WRITE_TIMEOUT_MS, endedSignIn } from './write.js';

/** @typedef {import('./router.js').Fetcher} Fetcher */
/** @typedef {{ status: number, body: unknown, ended: boolean } | null} Answer */
/** @typedef {(path: string, body: object) => Promise<Answer>} Post */
/** @typedef {Readonly<{ challenge: Uint8Array, rpId: string, userId: Uint8Array, at: number }>} RegPrepared */
/** @typedef {{ error: 'unreachable' | 'signed-out' | 'refused' | 'dismissed' | 'failed' | 'no challenge' }} RegError */

/** A prepared challenge is used only while younger than this: the store's 600 000 less two minutes for the prompt and the send. */
export const REG_PREPARED_MAX_MS = 480_000;

// The host pattern, copied from site/src/settings.ts (HOST_RE, line 64): the page cannot import it.
const HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/**
 * A post of JSON to the site: the answer, or null for a network failure or after the write timeout.
 * @param {Fetcher} fetcher
 * @returns {Post}
 */
export function makePost(fetcher) {
  return async (path, body) => {
    const controller = new AbortController();
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    let timedOut = false;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        resolve(null);
      }, WRITE_TIMEOUT_MS);
    });
    try {
      const res = /** @type {any} */ (
        await Promise.race([
          fetcher(path, {
            method: 'POST',
            credentials: 'same-origin',
            mode: 'same-origin',
            redirect: 'manual',
            // WebKit gives a non-GET the origin "null" under the site's no-referrer policy; same-origin keeps the real one.
            referrerPolicy: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify(body),
          }),
          timeout,
        ])
      );
      if (!res) return null;
      const ended = endedSignIn(res);
      /** @type {unknown} */
      let parsed = null;
      try {
        parsed = await Promise.race([Promise.resolve(res.json()).catch(() => null), timeout]);
      } catch {
        parsed = null;
      }
      // The write timeout covers the body too: a body that outlasts it is a failure to reach the site.
      if (timedOut) return null;
      return { status: res.status, body: parsed, ended };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}

/** @param {Answer} a @returns {RegError | null} */
function failureOf(a) {
  if (a === null) return { error: 'unreachable' };
  // An answer that is not of the shape (not null, not an object) is a refusal, not a throw.
  if (typeof a !== 'object') return { error: 'refused' };
  if (a.ended) return { error: 'signed-out' };
  return null;
}

/** @param {unknown} b @returns {Record<string, unknown> | null} */
function objectOf(b) {
  return typeof b === 'object' && b !== null && !Array.isArray(b) ? /** @type {Record<string, unknown>} */ (b) : null;
}

/**
 * Ask the site for a registration challenge ahead of the tap.
 * @param {Post} post
 * @returns {Promise<RegPrepared | RegError>}
 */
export async function prepareRegistration(post) {
  /** @type {Answer} */
  let answer;
  try {
    answer = await post('/api/register/challenge', {});
  } catch {
    answer = null;
  }
  const failed = failureOf(answer);
  if (failed) return failed;
  const body = objectOf(answer && answer.status === 201 ? answer.body : null);
  if (!body) return { error: 'refused' };
  const challenge = typeof body.challenge === 'string' ? base64urlDecode(body.challenge) : null;
  const userId = typeof body.userId === 'string' ? base64urlDecode(body.userId) : null;
  const rpId = body.rpId;
  if (!challenge || challenge.length !== 32) return { error: 'refused' };
  if (typeof rpId !== 'string' || !HOST_RE.test(rpId)) return { error: 'refused' };
  if (!userId || userId.length < 1 || userId.length > 64) return { error: 'refused' };
  return Object.freeze({ challenge, rpId, userId, at: Date.now() });
}

const BUFFER_LENGTH = /** @type {(this: unknown) => number} */ (Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')?.get);

/** @param {unknown} v @returns {Uint8Array | null} */
function bytesOf(v) {
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  try {
    // The intrinsic getter throws for anything that is not a real ArrayBuffer, whatever it says about itself.
    BUFFER_LENGTH.call(v);
    return new Uint8Array(/** @type {ArrayBuffer} */ (v));
  } catch {
    return null;
  }
}

/**
 * Create the key and send it. Its first statement asks for the key, so the passkey prompt follows the tap.
 * @param {RegPrepared} prepared
 * @param {{ create(options: object): unknown }} credentials
 * @param {Post} post
 * @returns {Promise<{ fingerprint: string } | RegError>}
 */
export async function register(prepared, credentials, post) {
  /** @type {any} */
  let made;
  try {
    made = await credentials.create({
      publicKey: {
        challenge: prepared.challenge,
        rp: { id: prepared.rpId, name: prepared.rpId },
        user: { id: prepared.userId, name: 'owner', displayName: 'owner' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
        attestation: 'none',
      },
    });
  } catch (e) {
    let name = '';
    try {
      name = /** @type {any} */ (e).name;
    } catch {
      name = '';
    }
    return { error: name === 'NotAllowedError' ? 'dismissed' : 'failed' };
  }
  /** @type {Uint8Array | null} */
  let clientData = null;
  /** @type {Uint8Array | null} */
  let attestation = null;
  /** @type {string | null} */
  let spki = null;
  try {
    const response = made && typeof made === 'object' ? made.response : null;
    clientData = response ? bytesOf(response.clientDataJSON) : null;
    attestation = response ? bytesOf(response.attestationObject) : null;
    if (response && typeof response.getPublicKey === 'function') {
      try {
        const key = bytesOf(response.getPublicKey());
        spki = key ? base64urlEncode(key) : null;
      } catch {
        spki = null;
      }
    }
  } catch {
    return { error: 'failed' };
  }
  if (!clientData || !attestation) return { error: 'failed' };
  /** @type {Answer} */
  let answer;
  try {
    answer = await post('/api/register', { clientDataJSON: base64urlEncode(clientData), attestationObject: base64urlEncode(attestation), spki });
  } catch {
    answer = null;
  }
  const failed = failureOf(answer);
  if (failed) return failed;
  if (answer && answer.status === 201) {
    const body = objectOf(answer.body);
    const fingerprint = body ? body.fingerprint : null;
    if (typeof fingerprint === 'string' && FINGERPRINT_RE.test(fingerprint)) return { fingerprint };
    return { error: 'refused' };
  }
  if (answer && answer.status === 409) return { error: 'no challenge' };
  return { error: 'refused' };
}
