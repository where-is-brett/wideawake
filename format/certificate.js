// @ts-check
// Whether the certificate of a session holds, for any project.
// Every field is read once, from an own data property; an accessor is refused and never called.
// The entries of `keys` are the exception: `keyForDay` reads them, and calls an accessor once.
// Nothing here throws out: a value of the wrong shape is refused.
import { ANSWER_ID_RE, CERT_TIME_RE, FINGERPRINT_RE, PUBLIC_KEY_RE, RAW_SIGNATURE_RE, base64urlDecode, certJson, certTimesOk, challengeOfJson, fingerprint, keyForDay, siteDay, switchJson, verifyPasskeyOver, verifyRawSignature } from './contract.js';

/** @typedef {{ id: string, mode: 'on' | 'off', key: string, publicKey: string, from: string, until: string, authenticatorData: string, clientDataJSON: string, signature: string, deviceKey: string | null, deviceSignature: string | null, switch: string | null, switchFrom: string | null }} Certificate */
/** @typedef {{ sha256: (bytes: Uint8Array) => Promise<Uint8Array>, verifyDer: (spki: Uint8Array, der: Uint8Array, message: Uint8Array) => Promise<boolean>, verifyRaw: (rawPublicKey: Uint8Array, rawSignature: Uint8Array, message: Uint8Array) => Promise<boolean> }} CertificateCrypto */

const CERTIFICATE_KEYS = ['id', 'mode', 'key', 'publicKey', 'from', 'until', 'authenticatorData', 'clientDataJSON', 'signature', 'deviceKey', 'deviceSignature', 'switch', 'switchFrom'];
const CRYPTO_KEYS = ['sha256', 'verifyDer', 'verifyRaw'];
const WHERE_KEYS = ['project', 'hostname', 'keys', 'timeZone'];

/**
 * A copy of an object's values, read once each, or null. The object must be an ordinary one
 * (prototype `Object.prototype` or null), with exactly these own string keys, each an enumerable
 * data property. An accessor is refused through its descriptor, so it is never called.
 * @param {unknown} o
 * @param {string[]} keys
 * @returns {Record<string, unknown> | null}
 */
export function plainCopy(o, keys) {
  try {
    if (typeof o !== 'object' || o === null || Array.isArray(o)) return null;
    const proto = Object.getPrototypeOf(o);
    if (proto !== Object.prototype && proto !== null) return null;
    const own = Reflect.ownKeys(o);
    if (own.length !== keys.length) return null;
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const k of keys) {
      if (!own.includes(k)) return null;
      const d = Object.getOwnPropertyDescriptor(o, k);
      if (d === undefined || !('value' in d) || d.enumerable !== true) return null;
      out[k] = d.value;
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Whether a string matches a pattern and decodes in its one canonical form to this many bytes.
 * @param {unknown} s
 * @param {RegExp} re
 * @param {number} bytes
 */
export function bytesOk(s, re, bytes) {
  if (typeof s !== 'string' || !re.test(s)) return false;
  const b = base64urlDecode(s);
  return b !== null && b.length === bytes;
}

/**
 * Whether a string is canonical base64url, of a character count within bounds.
 * @param {unknown} s
 * @param {number} min
 * @param {number} max
 */
function b64Within(s, min, max) {
  return typeof s === 'string' && s.length >= min && s.length <= max && base64urlDecode(s) !== null;
}

/**
 * A copy of the three crypto functions, each read once from an own data property, or null.
 * @param {unknown} crypto
 * @returns {CertificateCrypto | null}
 */
export function cryptoCopy(crypto) {
  const v = plainCopy(crypto, CRYPTO_KEYS);
  if (v === null) return null;
  const { sha256, verifyDer, verifyRaw } = v;
  if (typeof sha256 !== 'function' || typeof verifyDer !== 'function' || typeof verifyRaw !== 'function') return null;
  return /** @type {CertificateCrypto} */ ({ sha256, verifyDer, verifyRaw });
}

/**
 * The checked copy of a certificate, or null: an ordinary object with exactly the thirteen keys,
 * each an own data property of its shape, the off fields present exactly when the mode is off.
 * @param {unknown} value
 * @returns {Certificate | null}
 */
export function certificateOf(value) {
  const v = plainCopy(value, CERTIFICATE_KEYS);
  if (v === null) return null;
  const { id, mode, key, publicKey, from, until, authenticatorData, clientDataJSON, signature, deviceKey, deviceSignature, switch: sw, switchFrom } = v;
  if (mode !== 'on' && mode !== 'off') return null;
  if (typeof id !== 'string' || !ANSWER_ID_RE.test(id)) return null;
  if (typeof key !== 'string' || !FINGERPRINT_RE.test(key)) return null;
  if (!bytesOk(publicKey, PUBLIC_KEY_RE, 65)) return null;
  if (typeof from !== 'string' || !CERT_TIME_RE.test(from)) return null;
  if (!b64Within(authenticatorData, 50, 1400) || !b64Within(clientDataJSON, 1, 4000) || !b64Within(signature, 8, 96)) return null;
  if (mode === 'on') {
    if (typeof until !== 'string' || !CERT_TIME_RE.test(until)) return null;
    if (deviceKey !== null || deviceSignature !== null || sw !== null || switchFrom !== null) return null;
  } else {
    if (until !== '-') return null;
    if (!bytesOk(deviceKey, PUBLIC_KEY_RE, 65) || !bytesOk(deviceSignature, RAW_SIGNATURE_RE, 64)) return null;
    if (typeof sw !== 'string' || !ANSWER_ID_RE.test(sw)) return null;
    if (typeof switchFrom !== 'string' || !CERT_TIME_RE.test(switchFrom)) return null;
  }
  return /** @type {Certificate} */ ({ id, mode, key, publicKey, from, until, authenticatorData, clientDataJSON, signature, deviceKey, deviceSignature, switch: sw, switchFrom });
}

/**
 * Why a certificate does not hold, or null when it does. In order: the names and the times
 * (`signature`), the key in use on the day the certificate begins (`retired-key`), the passkey's
 * signature and, when the check is off, the device key's (`signature`). Never rejects; a throw
 * gives the reason of the step it came from.
 *
 * An off certificate's day is signed only by the device key: someone holding the phone could
 * backdate it past a retirement, back to the switch's own time, which the passkey signs
 * (`from >= switchFrom`).
 *
 * `where` is exactly `{ project, hostname, keys, timeZone }` and `crypto` exactly its 3 functions,
 * as plain objects of data properties; anything else gives `signature`. Whether another
 * certificate is held under the same id is the caller's to check.
 * @param {unknown} certificate
 * @param {unknown} where `{ project, hostname, keys, timeZone }`
 * @param {unknown} crypto
 * @returns {Promise<'signature' | 'retired-key' | null>}
 */
export async function certificateFault(certificate, where, crypto) {
  /** @type {'signature' | 'retired-key'} */
  let step = 'signature';
  try {
    const s = certificateOf(certificate);
    const w = plainCopy(where, WHERE_KEYS);
    const cr = cryptoCopy(crypto);
    if (s === null || w === null || cr === null) return 'signature';
    const { project, hostname, keys, timeZone } = w;

    // The times, and the names.
    if (typeof project !== 'string' || project === '' || typeof hostname !== 'string' || hostname === '') return 'signature';
    if (!certTimesOk(s)) return 'signature';
    if (s.mode === 'off') {
      const switchFrom = /** @type {string} */ (s.switchFrom);
      if (!certTimesOk({ mode: 'off', from: switchFrom, until: '-' })) return 'signature';
      if (!(Date.parse(s.from) >= Date.parse(switchFrom))) return 'signature';
    }

    // The key in use on the day the certificate begins, and its fingerprint. This is the first hash.
    step = 'retired-key';
    const e = keyForDay(/** @type {Parameters<typeof keyForDay>[0]} */ (keys), siteDay(Date.parse(s.from), /** @type {string} */ (timeZone)));
    if (e === null) return 'retired-key';
    const spki = base64urlDecode(e.spki);
    if (spki === null) return 'retired-key';
    if ((await fingerprint(spki, cr.sha256)) !== s.key) return 'retired-key';

    // The passkey's assertion over the certificate (on) or over the switch (off).
    step = 'signature';
    const text = s.mode === 'on'
      ? certJson({ session: s.id, project, mode: 'on', publicKey: s.publicKey, from: s.from, until: s.until })
      : switchJson({ switch: /** @type {string} */ (s.switch), project, to: 'off', deviceKey: /** @type {string} */ (s.deviceKey), from: /** @type {string} */ (s.switchFrom) });
    const challenge = await challengeOfJson(text, cr.sha256);
    const passkey = await verifyPasskeyOver(
      { authenticatorData: s.authenticatorData, clientDataJSON: s.clientDataJSON, signature: s.signature },
      { hostname, challenge, spki },
      { sha256: cr.sha256, verifyDer: cr.verifyDer },
    );
    if (!passkey.ok) return 'signature';

    // Off, the device key's signature over the certificate.
    if (s.mode === 'off') {
      const device = await verifyRawSignature(
        /** @type {string} */ (s.deviceKey),
        /** @type {string} */ (s.deviceSignature),
        certJson({ session: s.id, project, mode: 'off', publicKey: s.publicKey, from: s.from, until: '-' }),
        cr.verifyRaw,
      );
      if (device !== true) return 'signature';
    }
    return null;
  } catch {
    return step;
  }
}
