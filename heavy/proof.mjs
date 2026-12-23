// @ts-nocheck
// Do not edit; run heavy/join.ts. Copied byte for byte by projects that check heavy approvals.
// heavy proof format 1

// ---- format/contract.js ----
// @ts-check
// The data rules shared by the page, the Worker and the Mac side. Plain JavaScript,
// no imports: hashing is passed in, so one text runs under WebCrypto and under Node.

/** @typedef {{ name: string, text: string }} Field */
/** @typedef {(bytes: Uint8Array) => Promise<Uint8Array>} Sha256 */
/** @typedef {(spki: Uint8Array, der: Uint8Array, message: Uint8Array) => Promise<boolean>} VerifyDer */
/** @typedef {(rawPublicKey: Uint8Array, rawSignature: Uint8Array, message: Uint8Array) => Promise<boolean>} VerifyRaw */

/** The eleven field names, in the one order a version-2 list keeps. */
export const FIELD_ORDER = Object.freeze(/** @type {const} */ (['question', 'proposal', 'option', 'why', 'otherwise', 'meanwhile', 'context', 'purpose', 'asked', 'by', 'settles']));
/** Every field that stands exactly once: the order without the two that repeat, `option` and `settles`. */
export const SINGLE_FIELDS = Object.freeze(FIELD_ORDER.filter((n) => n !== 'option' && n !== 'settles'));
/** The names version 1 knows: the order without `by` and `settles`, which came later. */
export const V1_FIELD_NAMES = Object.freeze(FIELD_ORDER.filter((n) => n !== 'by' && n !== 'settles'));
/** The most `settles` lines one item holds. */
export const SETTLES_MAX = 5;
/** The kinds of card a `by` text may name. */
export const KINDS = Object.freeze(/** @type {const} */ (['tap', 'confirm', 'session']));
/** The four kinds of answer (the check on or off, a tap or a confirmation). */
export const ANSWER_KINDS = Object.freeze(/** @type {const} */ (['tap', 'confirmed', 'tap-off', 'confirmed-off']));
/** What an answer chose: the proposal, or one of the options. */
export const CHOICES = Object.freeze(/** @type {const} */ (['proposed', 'option']));
/** The states a receipt may name. */
export const RECEIPT_STATES = Object.freeze(/** @type {const} */ (['picked-up', 'landed', 'not-recorded']));
/** The reasons a receipt may give, sixteen. */
export const RECEIPT_REASONS = Object.freeze(/** @type {const} */ (['signature', 'answer-signature', 'retired-key', 'not-waiting', 'session', 'kind', 'changed', 'not-on-main', 'before-display', 'behind', 'too-old', 'outside-session', 'check-off', 'text', 'barred', 'answered']));
/** The shape any receipt reason takes. */
export const RECEIPT_REASON_RE = /^[a-z-]{1,32}$/;
/** The shape of any `by` text. */
export const BY_RE = /^[a-z-]{1,16}$/;
/** The shape of an answer id, a session id or a switch id: 26 characters of Crockford base 32. */
export const ANSWER_ID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
/** A full commit. */
export const COMMIT40_RE = /^[0-9a-f]{40}$/;
/** A SHA-256 digest in lowercase hex. */
export const HEX64_RE = /^[0-9a-f]{64}$/;
/** The time zone whose midnight ends the day, when a site or a Mac script is given none. */
export const DEFAULT_DAY_TIME_ZONE = 'UTC';

/**
 * The zone when it is a time zone this program takes (letters, underscores, plus and minus, in slash-joined parts, and one the
 * runtime knows), else null.
 * @param {unknown} zone
 * @returns {string | null}
 */
export function checkTimeZone(zone) {
  if (typeof zone !== 'string' || !/^[A-Za-z_]+(\/[A-Za-z_+-]+)*$/.test(zone)) return null;
  if (KNOWN_ZONES.has(zone)) return zone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch {
    return null;
  }
  KNOWN_ZONES.add(zone);
  return zone;
}
/** The zones the runtime has accepted, so a zone is looked up once and not on every day asked. */
const KNOWN_ZONES = new Set();

/**
 * Barred code point ranges, inclusive, merged. They are the control and separator ranges
 * together with the whole Default_Ignorable_Code_Point set (DerivedCoreProperties, Unicode 18.0),
 * as explicit ranges. A lone surrogate is barred too (see hasBarred). When a later Unicode
 * version adds a default-ignorable code point, extend these ranges.
 * @type {ReadonlyArray<readonly [number, number]>}
 */
export const BARRED = Object.freeze(
  [
    [0x0000, 0x001f],
    [0x007f, 0x009f],
    [0x00ad, 0x00ad],
    [0x034f, 0x034f],
    [0x061c, 0x061c],
    [0x115f, 0x1160],
    [0x17b4, 0x17b5],
    [0x180b, 0x180f],
    [0x200b, 0x200f],
    [0x2028, 0x202e],
    [0x2060, 0x206f],
    [0x3164, 0x3164],
    [0xfe00, 0xfe0f],
    [0xfeff, 0xfeff],
    [0xffa0, 0xffa0],
    [0xfff0, 0xfffb],
    [0x1bca0, 0x1bca3],
    [0x1d173, 0x1d17a],
    [0xe0000, 0xe0fff],
  ].map((r) => Object.freeze(/** @type {[number, number]} */ (r))),
);

/**
 * Split an options line on "; ", trim each part, drop an empty part.
 * @param {string} line
 * @returns {string[]}
 */
export function splitOptions(line) {
  return line
    .split('; ')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

/**
 * Whether the text holds a barred code point or a lone surrogate.
 * @param {string} text
 * @returns {boolean}
 */
export function hasBarred(text) {
  for (const ch of text) {
    const cp = /** @type {number} */ (ch.codePointAt(0));
    if (cp >= 0xd800 && cp <= 0xdfff) return true;
    for (const [a, b] of BARRED) if (cp >= a && cp <= b) return true;
  }
  return false;
}

/**
 * Whether no field text holds a barred character (a line break included).
 * @param {Field[]} fields
 * @returns {boolean}
 */
export function answerable(fields) {
  return fields.every((f) => !hasBarred(f.text));
}

/**
 * The day, as YYYY-MM-DD, in the given time zone, built from the date parts (no locale layout is relied on). A zone that
 * is not given, or is refused, throws, so the host's own zone is never used by accident.
 * @param {number} ms
 * @param {string} zone
 * @returns {string}
 */
export function siteDay(ms, zone) {
  if (checkTimeZone(zone) === null) throw new Error(`not a time zone: ${zone}`);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
  /** @param {string} type */
  const part = (type) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year').padStart(4, '0')}-${part('month').padStart(2, '0')}-${part('day').padStart(2, '0')}`;
}

/**
 * The SHA-256 digest from a hasher, as bytes the caller can trust: a `Uint8Array` or an
 * `ArrayBuffer` of exactly 32 bytes, else a throw. Nothing else is taken for a digest, so a
 * wrong hasher can never give a hash of nothing.
 * @param {Sha256} sha256
 * @param {Uint8Array} bytes
 * @returns {Promise<Uint8Array>}
 */
async function digestOf(sha256, bytes) {
  const raw = /** @type {unknown} */ (await sha256(bytes));
  if (!(raw instanceof Uint8Array) && !(raw instanceof ArrayBuffer)) throw new Error('a SHA-256 digest is bytes');
  const digest = new Uint8Array(raw);
  if (digest.length !== 32) throw new Error('a SHA-256 digest is 32 bytes');
  return digest;
}

/**
 * Lowercase hex of bytes.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function hexOf(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The revision of an entry: SHA-256 of its project, id and fields, as 64 lowercase hex characters.
 * @param {string} project
 * @param {string} item
 * @param {Field[]} fields
 * @param {Sha256} sha256
 * @returns {Promise<string>}
 */
export async function rev(project, item, fields, sha256) {
  const bytes = new TextEncoder().encode(JSON.stringify([project, item, fields.map((f) => [f.name, f.text])]));
  return hexOf(await digestOf(sha256, bytes));
}

/**
 * Whether the text is the one the choice names: the proposal, or one of the options.
 * @param {Field[]} fields
 * @param {string} choice
 * @param {string} text
 * @returns {boolean}
 */
export function isChoiceText(fields, choice, text) {
  if (choice === 'proposed') {
    const p = fields.find((f) => f.name === 'proposal');
    return p !== undefined && p.text !== '' && p.text === text;
  }
  if (choice === 'option') return text.trim() !== '' && fields.some((f) => f.name === 'option' && f.text === text);
  return false;
}

/**
 * Check a version-2 field list: every single-valued name once, in FIELD_ORDER, with an
 * empty text where a value is missing; `option` takes zero or more places at its point,
 * and `settles` zero to SETTLES_MAX at its own. A list with none of the latter is the list
 * from before the name, so its rev is unmoved.
 * Gives a reason that holds no field text, or null.
 * @param {Field[]} fields
 * @returns {string | null}
 */
export function checkFieldsV2(fields) {
  if (!Array.isArray(fields) || fields.some((f) => !f || typeof f.name !== 'string' || typeof f.text !== 'string')) return 'a field is malformed';
  let i = 0;
  for (const name of FIELD_ORDER) {
    if (name === 'option') {
      while (i < fields.length && fields[i].name === 'option') {
        if (fields[i].text.trim() === '') return `field ${i}: empty option`;
        i++;
      }
      continue;
    }
    if (name === 'settles') {
      // A sixth line is left where it is and refused below, as any field out of place is.
      for (let n = 0; n < SETTLES_MAX && i < fields.length && fields[i].name === 'settles'; n++, i++) {
        if (fields[i].text.trim() === '') return `field ${i}: empty settles`;
      }
      continue;
    }
    if (i >= fields.length) return `${name} is missing`;
    if (fields[i].name !== name) return `field ${i}: expected ${name}`;
    if (name === 'by' && !BY_RE.test(fields[i].text)) return `field ${i}: by is not of the shape`;
    i++;
  }
  if (i < fields.length) return `field ${i}: not expected here`;
  return null;
}

/**
 * The kind of card a list asks for: the `by` text if one of KINDS, else 'session'.
 * @param {Field[]} fields
 * @returns {'tap' | 'confirm' | 'session'}
 */
export function kindOf(fields) {
  const by = fields.find((f) => f.name === 'by');
  if (by && by.text === 'tap') return 'tap';
  if (by && by.text === 'confirm') return 'confirm';
  return 'session';
}

/** The shape of a public key's text: 87 characters of the base64url alphabet, the first two `B` then `A` to `P`, which is a first byte of exactly 0x04 (an uncompressed point). The rest of the point is checked when the key is decoded, in the key checks that follow. */
export const PUBLIC_KEY_RE = /^B[A-P][A-Za-z0-9_-]{85}$/;
/** The shape of a raw P-256 signature (r then s, 64 bytes) as 86 characters of base64url. */
export const RAW_SIGNATURE_RE = /^[A-Za-z0-9_-]{86}$/;
/** The one shape of a certificate time: UTC, whole seconds, a `Z`. */
export const CERT_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
/** The shape of a key's fingerprint: 20 characters of lowercase base 32. */
export const FINGERPRINT_RE = /^[a-z2-7]{20}$/;

/**
 * The intrinsic getter behind a typed array's tag, taken once at load. It answers the real element
 * type of a real typed array, and undefined for anything else, whatever tag an object claims.
 * @type {(this: unknown) => string | undefined}
 */
const TYPED_ARRAY_NAME = /** @type {{ get: (this: unknown) => string | undefined }} */ (
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)
).get;

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

/**
 * Base64url (RFC 4648, section 5) without padding.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function base64urlEncode(bytes) {
  let out = '';
  let i = 0;
  for (; i + 3 <= bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64URL[(n >> 18) & 63] + B64URL[(n >> 12) & 63] + B64URL[(n >> 6) & 63] + B64URL[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    out += B64URL[(n >> 18) & 63] + B64URL[(n >> 12) & 63];
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += B64URL[(n >> 18) & 63] + B64URL[(n >> 12) & 63] + B64URL[(n >> 6) & 63];
  }
  return out;
}

/**
 * Decode base64url in its one canonical form, or give null. It refuses padding, any
 * character outside the alphabet, a length one more than a multiple of four, and
 * non-zero unused bits, so one text is one byte string and one byte string is one text.
 * @param {string} s
 * @returns {Uint8Array | null}
 */
export function base64urlDecode(s) {
  if (typeof s !== 'string' || s.length % 4 === 1) return null;
  const vals = [];
  for (let i = 0; i < s.length; i++) {
    const v = B64URL.indexOf(s[i]);
    if (v < 0) return null;
    vals.push(v);
  }
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  let i = 0;
  for (; i + 4 <= vals.length; i += 4) {
    const n = (vals[i] << 18) | (vals[i + 1] << 12) | (vals[i + 2] << 6) | vals[i + 3];
    out[o++] = (n >> 16) & 255;
    out[o++] = (n >> 8) & 255;
    out[o++] = n & 255;
  }
  const rest = vals.length - i;
  if (rest === 2) {
    if (vals[i + 1] & 15) return null;
    out[o++] = (vals[i] << 2) | (vals[i + 1] >> 4);
  } else if (rest === 3) {
    if (vals[i + 2] & 3) return null;
    out[o++] = (vals[i] << 2) | (vals[i + 1] >> 4);
    out[o++] = ((vals[i + 1] & 15) << 4) | (vals[i + 2] >> 2);
  }
  return out;
}

/**
 * Base 32 (RFC 4648, section 6), lowercase, without padding.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function base32(bytes) {
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(acc >> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(acc << (5 - bits)) & 31];
  return out;
}

/**
 * A key's fingerprint: the first 100 bits of the SHA-256 of its encoded form, as 20
 * characters of base32.
 * @param {Uint8Array} spki
 * @param {Sha256} sha256
 * @returns {Promise<string>}
 */
export async function fingerprint(spki, sha256) {
  const digest = await digestOf(sha256, spki);
  return base32(digest.subarray(0, 13)).slice(0, 20);
}

/**
 * A DER ECDSA P-256 signature as the raw 64 bytes r then s, each left-padded to 32 bytes,
 * or null. Only strict DER is taken: `30 L 02 Lr r 02 Ls s` and nothing after it; every
 * length is one byte below 0x80 (no long form); L is exactly 2 + Lr + 2 + Ls and L + 2 is
 * the input's length; each number is 1 to 33 bytes; a leading 00 only when the next byte is
 * 0x80 or more, and otherwise the first byte is below 0x80 (never negative); neither number
 * is zero; each is at most 32 bytes once a leading zero is dropped.
 * @param {Uint8Array} der
 * @returns {Uint8Array | null}
 */
export function derToRaw(der) {
  if (!(der instanceof Uint8Array) || der.length < 8) return null;
  if (der[0] !== 0x30) return null;
  const L = der[1];
  if (L >= 0x80 || L + 2 !== der.length) return null;
  if (der[2] !== 0x02) return null;
  const lr = der[3];
  if (lr < 1 || lr > 33) return null;
  const rStart = 4;
  const sTag = rStart + lr;
  if (sTag + 2 > der.length || der[sTag] !== 0x02) return null;
  const ls = der[sTag + 1];
  if (ls < 1 || ls > 33) return null;
  const sStart = sTag + 2;
  if (2 + lr + 2 + ls !== L || sStart + ls !== der.length) return null;
  const r = derNumber(der.subarray(rStart, rStart + lr));
  const s = derNumber(der.subarray(sStart, sStart + ls));
  if (r === null || s === null) return null;
  const out = new Uint8Array(64);
  out.set(r, 32 - r.length);
  out.set(s, 64 - s.length);
  return out;
}

/**
 * The magnitude of a minimal, positive, non-zero DER INTEGER body of at most 32 bytes once
 * its one leading zero is dropped, or null.
 * @param {Uint8Array} b
 * @returns {Uint8Array | null}
 */
function derNumber(b) {
  let v = b;
  if (b[0] === 0x00) {
    if (b.length < 2 || b[1] < 0x80) return null;
    v = b.subarray(1);
  } else if (b[0] >= 0x80) {
    return null;
  }
  if (v.length > 32 || v.every((x) => x === 0)) return null;
  return v;
}

/** The 26-byte header of the encoding (SPKI) of a P-256 public key, before its point. */
const SPKI_HEADER = Uint8Array.from([0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00]);

/**
 * The one rule for a key's encoding, used by every caller and by the helpers that verify: 91 bytes, the header, then an uncompressed point
 * (first byte 0x04; a compressed or hybrid point is refused). Whether the point is on the
 * curve is left to the verifier, and a failure there is a refusal.
 * @param {Uint8Array} b
 * @returns {boolean}
 */
export function isP256Spki(b) {
  if (!(b instanceof Uint8Array) || b.length !== 91) return false;
  for (let i = 0; i < SPKI_HEADER.length; i++) if (b[i] !== SPKI_HEADER[i]) return false;
  return b[SPKI_HEADER.length] === 0x04;
}

/**
 * The encoding (SPKI, 91 bytes) of an uncompressed P-256 point of 65 bytes, or null.
 * @param {Uint8Array} raw65
 * @returns {Uint8Array | null}
 */
export function rawP256ToSpki(raw65) {
  if (!(raw65 instanceof Uint8Array) || raw65.length !== 65) return null;
  const spki = new Uint8Array(91);
  spki.set(SPKI_HEADER, 0);
  spki.set(raw65, SPKI_HEADER.length);
  return isP256Spki(spki) ? spki : null;
}

/**
 * Whether a text holds no lone surrogate, so its UTF-8 is one the text alone can give
 * (an encoder gives a lone surrogate the bytes of U+FFFD, which a second text would share).
 * @param {string} text
 * @returns {boolean}
 */
function isWellFormed(text) {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = text.charCodeAt(i + 1);
      if (!(d >= 0xdc00 && d <= 0xdfff)) return false;
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) return false;
  }
  return true;
}

/**
 * Whether a raw 64-byte signature (base64url, 86 characters) over the message's UTF-8
 * verifies under a raw public key (base64url, 87 characters, an uncompressed point).
 * Any shape that is off, or a throw from the verifier, is false.
 * @param {string} publicKey
 * @param {string} signature
 * @param {string} message
 * @param {VerifyRaw} verifyRaw
 * @returns {Promise<boolean>}
 */
export async function verifyRawSignature(publicKey, signature, message, verifyRaw) {
  if (typeof publicKey !== 'string' || typeof signature !== 'string' || typeof message !== 'string') return false;
  if (!PUBLIC_KEY_RE.test(publicKey) || !RAW_SIGNATURE_RE.test(signature)) return false;
  const raw65 = base64urlDecode(publicKey);
  const raw64 = base64urlDecode(signature);
  if (raw65 === null || raw64 === null || rawP256ToSpki(raw65) === null || raw64.length !== 64) return false;
  if (!isWellFormed(message)) return false;
  try {
    return (await verifyRaw(raw65, raw64, new TextEncoder().encode(message))) === true;
  } catch {
    return false;
  }
}

/** The longest a session's certificate may run: 12 hours. */
export const SESSION_MAX_MS = 43_200_000;
/** How long a switch to on waits for its check before it is stale. */
export const SWITCH_PENDING_MS = 600_000;
/** Whether turning the check on needs the check itself. */
export const SWITCH_ON_NEEDS_CHECK = true;
/** How long the check may stay off: `null` means no end. */
export const OFF_MAX_MS = null;
/**
 * Whether answers given with the check off count. This is the dashboard's own copy; the joined file carries the same text, and the two may differ for a while.
 */
export const CHECK_OFF_COUNTS = false;

/**
 * The text a session certificate is signed over. An off certificate has `until` `'-'` and
 * no other, so one certificate has one text.
 * @param {{ session: string, project: string, mode: 'on' | 'off', publicKey: string, from: string, until: string }} c
 * @returns {string}
 */
export function certJson(c) {
  if (c.mode === 'off' && c.until !== '-') throw new Error('an off certificate has no end but "-"');
  return JSON.stringify(['session', c.session, c.project, c.mode, c.publicKey, c.from, c.until]);
}

/**
 * The text a switch is signed over. Off carries the device key; on carries none, and one
 * given is ignored.
 * @param {{ switch: string, project: string, to: 'on' | 'off', deviceKey?: string, from: string }} s
 * @returns {string}
 */
export function switchJson(s) {
  if (s.to === 'off') {
    if (typeof s.deviceKey !== 'string') throw new Error('a switch to off carries a device key');
    return JSON.stringify(['switch', s.switch, s.project, 'off', s.deviceKey, s.from]);
  }
  if (s.to === 'on') return JSON.stringify(['switch', s.switch, s.project, 'on', s.from]);
  throw new Error('a switch goes to on or off');
}

/** The Undo waits the principal may choose, in seconds: 0 is Off. */
export const WAIT_SECONDS = Object.freeze(/** @type {const} */ ([0, 10, 30, 60]));

/**
 * The text a change of the Undo wait is signed over. The tag comes first, so it is never
 * the text of a certificate or a switch.
 * @param {{ wait: string, project: string, seconds: 0 | 10 | 30 | 60, from: string }} w
 * @returns {string}
 */
export function waitJson(w) {
  if (!WAIT_SECONDS.includes(w.seconds)) throw new Error('a wait is 0, 10, 30 or 60 seconds');
  return JSON.stringify(['wait', w.wait, w.project, w.seconds, w.from]);
}

/**
 * A passkey's challenge: the 32 bytes of the SHA-256 of the text's UTF-8.
 * @param {string} text
 * @param {Sha256} sha256
 * @returns {Promise<Uint8Array>}
 */
export async function challengeOfJson(text, sha256) {
  return digestOf(sha256, new TextEncoder().encode(text));
}

/**
 * The hash an answer's signature covers: lowercase hex SHA-256 of the UTF-8 of the stated
 * array. The values are taken as given; callers check their shapes first.
 * @param {{ id: string, project: string, item: string, kind: string, choice: string, text: string, day: string, rev: string, builtFrom: string }} a
 * @param {Sha256} sha256
 * @returns {Promise<string>}
 */
export async function answerHash(a, sha256) {
  const bytes = new TextEncoder().encode(JSON.stringify([a.id, a.project, a.item, a.kind, a.choice, a.text, a.day, a.rev, a.builtFrom]));
  return hexOf(await digestOf(sha256, bytes));
}

/**
 * The text an answer's session signs.
 * @param {string} session
 * @param {string} hash
 * @returns {string}
 */
export function answerMessage(session, hash) {
  return JSON.stringify(['answer', session, hash]);
}

/** The header that carries a signed request. */
export const LOCK_HEADER = 'Wideawake-Session';

/** The signed request header: id, time in milliseconds, raw signature. */
export const LOCK_HEADER_RE = /^([0-9A-HJKMNP-TV-Z]{26})\.([0-9]{1,16})\.([A-Za-z0-9_-]{86})$/;

/** How far a request's time may be from the server's, in milliseconds. */
export const REQUEST_SKEW_MS = 300_000;

/** The most bytes of a request body the lock reads. */
export const LOCK_BODY_MAX = 65_536;

/** The routes that need no signed request, in order. */
export const OPEN_ROUTES = Object.freeze([
  Object.freeze(['GET', '/api/lock']),
  Object.freeze(['POST', '/api/answering/begin']),
  Object.freeze(['POST', '/api/answering/start']),
  Object.freeze(['POST', '/api/register/challenge']),
  Object.freeze(['POST', '/api/register']),
  Object.freeze(['POST', '/api/answering/switch/begin']),
  Object.freeze(['POST', '/api/answering/switch']),
  Object.freeze(['POST', '/api/answers']),
]);

/**
 * Whether a method and a path (without its query) are on the open list.
 * @param {string} method
 * @param {string} path
 * @returns {boolean}
 */
export function isOpenRoute(method, path) {
  const m = String(method).toUpperCase();
  return OPEN_ROUTES.some(([om, op]) => om === m && op === path);
}

/**
 * The text a request's session signs.
 * @param {string} session
 * @param {string} t
 * @param {string} method
 * @param {string} pathAndQuery
 * @param {string} bodyHash
 * @returns {string}
 */
export function requestMessage(session, t, method, pathAndQuery, bodyHash) {
  return JSON.stringify(['request', session, t, method, pathAndQuery, bodyHash]);
}

/** @param {number} y */
function isLeap(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/**
 * @param {number} y
 * @param {number} m 1 to 12
 */
function daysInMonth(y, m) {
  return m === 2 ? (isLeap(y) ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31;
}

/**
 * The milliseconds of a certificate time, or null unless it is of the one shape and a real
 * time, checked by its parts (the month, the day within its month with leap years counted,
 * the hour, the minute and the second).
 * @param {unknown} s
 * @returns {number | null}
 */
function certTimeMs(s) {
  if (typeof s !== 'string' || !CERT_TIME_RE.test(s)) return null;
  const [y, mo, d, h, mi, se] = /** @type {number[]} */ (s.match(/\d+/g)?.map(Number));
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo) || h > 23 || mi > 59 || se > 59) return null;
  const t = new Date(0);
  t.setUTCFullYear(y, mo - 1, d);
  t.setUTCHours(h, mi, se, 0);
  return t.getTime();
}

/**
 * Whether a certificate's times are the ones allowed: the mode is on or off; `from` is a
 * real time of the one shape; on, `until` is one too and `0 < until - from <= SESSION_MAX_MS`;
 * off, `until` is exactly '-'. Never throws.
 * @param {{ mode: string, from: string, until: string }} c
 * @returns {boolean}
 */
export function certTimesOk(c) {
  try {
    if (c === null || typeof c !== 'object') return false;
    // Each field is read once; a getter cannot answer twice.
    const mode = c.mode;
    const fromText = c.from;
    const untilText = c.until;
    const from = certTimeMs(fromText);
    if (from === null) return false;
    if (mode === 'off') return untilText === '-';
    if (mode !== 'on') return false;
    const until = certTimeMs(untilText);
    if (until === null) return false;
    return until > from && until - from <= SESSION_MAX_MS;
  } catch {
    return false;
  }
}

/**
 * The day before a real YYYY-MM-DD day, by calendar arithmetic on its parts (never by
 * subtracting a day's milliseconds, which a daylight-saving change breaks).
 * @param {string} day
 * @returns {string}
 */
function dayBefore(day) {
  let [y, m, d] = day.split('-').map(Number);
  if (d > 1) d -= 1;
  else if (m > 1) {
    m -= 1;
    d = daysInMonth(y, m);
  } else {
    y -= 1;
    m = 12;
    d = 31;
  }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Whether an answer's day is real and inside a session: not before the day before the
 * day of `from`, and, on, not after the day of `until`, the days taken in the given zone. False unless the times hold.
 * Never throws, except for a zone that is not given or is refused, as for siteDay.
 * @param {{ mode: string, from: string, until: string }} c
 * @param {string} answerDay
 * @param {string} zone
 * @returns {boolean}
 */
export function sessionDaysOk(c, answerDay, zone) {
  if (checkTimeZone(zone) === null) throw new Error(`not a time zone: ${zone}`);
  try {
    if (c === null || typeof c !== 'object') return false;
    // Each field is read once; the times are checked on those reads and used from them.
    const mode = c.mode;
    const from = c.from;
    const until = c.until;
    if (!certTimesOk({ mode, from, until })) return false;
    if (typeof answerDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(answerDay)) return false;
    const [y, m, d] = answerDay.split('-').map(Number);
    if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return false;
    const first = dayBefore(siteDay(/** @type {number} */ (certTimeMs(from)), zone));
    if (answerDay < first) return false;
    if (mode === 'on' && answerDay > siteDay(/** @type {number} */ (certTimeMs(until)), zone)) return false;
    return true;
  } catch {
    return false;
  }
}

/** The reasons a passkey assertion is refused, in the order its checks run. */
export const ASSERTION_FAILS = Object.freeze(/** @type {const} */ (['encoding', 'type', 'challenge', 'origin', 'cross-origin', 'top-origin', 'site-name', 'user-present', 'unlock-check', 'key', 'signature']));

/**
 * The client-data checks both a passkey assertion and a registration share, in a fixed order: the bytes are fatal
 * UTF-8 text holding one plain JSON object (encoding), then `type`, the challenge, the origin, cross-origin and
 * top-origin. `want.challenge` is read at the challenge step and `want.hostname` at the origin step, each once.
 * `mark` is told each step before it runs, so a caller's throw gives that step. Gives the reason that failed, or the
 * hostname that was read.
 * @param {Uint8Array} clientBytes
 * @param {string} type
 * @param {{ hostname: string, challenge: Uint8Array }} want
 * @param {(step: typeof ASSERTION_FAILS[number]) => void} mark
 * @returns {{ reason: typeof ASSERTION_FAILS[number] } | { hostname: string }}
 */
function checkClientData(clientBytes, type, want, mark) {
  /** @type {unknown} */
  let client;
  try {
    client = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(clientBytes));
  } catch {
    return { reason: 'encoding' };
  }
  if (typeof client !== 'object' || client === null || Array.isArray(client)) return { reason: 'encoding' };
  const json = /** @type {Record<string, unknown>} */ (client);

  mark('type');
  if (json.type !== type) return { reason: 'type' };
  mark('challenge');
  // Read once, then copied once: the copy's length is the typed array's own, not a property that can answer twice.
  const given = want.challenge;
  if (!(given instanceof Uint8Array) || !ArrayBuffer.isView(given) || TYPED_ARRAY_NAME.call(given) !== 'Uint8Array') return { reason: 'challenge' };
  const wanted = new Uint8Array(given);
  if (wanted.length !== 32) return { reason: 'challenge' };
  if (typeof json.challenge !== 'string' || json.challenge !== base64urlEncode(wanted)) return { reason: 'challenge' };
  mark('origin');
  const hostname = want.hostname;
  if (typeof hostname !== 'string' || hostname.length === 0 || json.origin !== 'https://' + hostname) return { reason: 'origin' };
  mark('cross-origin');
  if (Object.hasOwn(json, 'crossOrigin') && json.crossOrigin !== false) return { reason: 'cross-origin' };
  mark('top-origin');
  if (Object.hasOwn(json, 'topOrigin') && json.topOrigin !== json.origin) return { reason: 'top-origin' };
  return { hostname };
}

/**
 * Whether a client-data answer is a refusal: its own `reason`, never one found on the prototype chain.
 * @param {{ reason: typeof ASSERTION_FAILS[number] } | { hostname: string }} answer
 * @returns {answer is { reason: typeof ASSERTION_FAILS[number] }}
 */
function isRefusal(answer) {
  return Object.hasOwn(answer, 'reason');
}

/**
 * The authenticator-data checks both share, in a fixed order: the first 32 bytes are the hash of the site name
 * (site-name), then the user-present bit, then the unlock-check bit. `mark` is told each step before it runs.
 * Gives the reason that failed, or null.
 * @param {Uint8Array} data
 * @param {string} hostname
 * @param {Sha256} sha256
 * @param {(step: typeof ASSERTION_FAILS[number]) => void} mark
 * @returns {Promise<typeof ASSERTION_FAILS[number] | null>}
 */
async function checkAuthenticatorData(data, hostname, sha256, mark) {
  mark('site-name');
  const siteHash = await digestOf(sha256, new TextEncoder().encode(hostname));
  for (let i = 0; i < 32; i++) if (data[i] !== siteHash[i]) return 'site-name';
  mark('user-present');
  if ((data[32] & 0x01) === 0) return 'user-present';
  mark('unlock-check');
  if ((data[32] & 0x04) === 0) return 'unlock-check';
  return null;
}

/**
 * Every check of a passkey assertion over a challenge the caller already has, in a fixed
 * order; the first that fails gives its reason. It never throws. The hash of the client
 * data is over the decoded bytes, never over their text or a re-serialised JSON.
 * @param {{ authenticatorData: string, clientDataJSON: string, signature: string }} a
 * @param {{ hostname: string, challenge: Uint8Array, spki: Uint8Array }} want
 * @param {{ sha256: Sha256, verifyDer: VerifyDer }} c
 * @returns {Promise<{ ok: true } | { ok: false, reason: typeof ASSERTION_FAILS[number] }>}
 */
export async function verifyPasskeyOver(a, want, c) {
  /** @type {typeof ASSERTION_FAILS[number]} */
  let step = 'encoding';
  /** @param {typeof ASSERTION_FAILS[number]} reason */
  const refuse = (reason) => ({ ok: /** @type {const} */ (false), reason });
  try {
    if (typeof a !== 'object' || a === null) return refuse('encoding');
    if (typeof a.authenticatorData !== 'string' || typeof a.clientDataJSON !== 'string' || typeof a.signature !== 'string') return refuse('encoding');
    const data = base64urlDecode(a.authenticatorData);
    const clientBytes = base64urlDecode(a.clientDataJSON);
    const der = base64urlDecode(a.signature);
    if (data === null || clientBytes === null || der === null || data.length < 37) return refuse('encoding');
    const checked = checkClientData(clientBytes, 'webauthn.get', want, (s) => { step = s; });
    if (isRefusal(checked)) return refuse(checked.reason);
    const hostname = checked.hostname;
    const early = await checkAuthenticatorData(data, hostname, c.sha256, (s) => { step = s; });
    if (early !== null) return refuse(early);
    step = 'key';
    // Read once, then copied once, as the challenge is: the rule and the verify see the same bytes.
    const givenKey = want.spki;
    if (!(givenKey instanceof Uint8Array) || !ArrayBuffer.isView(givenKey) || TYPED_ARRAY_NAME.call(givenKey) !== 'Uint8Array') return refuse('key');
    const spki = new Uint8Array(givenKey);
    if (!isP256Spki(spki)) return refuse('key');
    step = 'signature';
    const clientHash = await digestOf(c.sha256, clientBytes);
    const message = new Uint8Array(data.length + 32);
    message.set(data, 0);
    message.set(clientHash, data.length);
    if ((await c.verifyDer(spki, der, message)) !== true) return refuse('signature');
    return { ok: true };
  } catch {
    return refuse(step);
  }
}

/** @typedef {{ fingerprint: string, spki: string, from: string, until: null }} AnswerKey */
/** @typedef {{ spki: string, from: string, until: string | null }} KeyFileEntry */

/**
 * Whether a value is a string of the shape YYYY-MM-DD that names a real calendar day.
 * @param {unknown} s
 * @returns {s is string}
 */
function isRealDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

/**
 * Whether a value is the text of a key's encoding in its one canonical form: base64url of 91 bytes that pass `isP256Spki`.
 * @param {unknown} s
 * @returns {s is string}
 */
function isSpkiText(s) {
  if (typeof s !== 'string') return false;
  const b = base64urlDecode(s);
  return b !== null && isP256Spki(b);
}

/**
 * The one key the Worker trusts, from the text of `ANSWER_KEY`: a JSON array of exactly one object with exactly the
 * keys `fingerprint`, `spki`, `from` and `until`, where `fingerprint` has the shape of a fingerprint (not checked against the key),
 * `spki` passes the one key rule, `from` is a real day and `until` is `null`. Anything else (two entries, a retired
 * entry, malformed text, a value that is not a text) is null, which counts as no key. Never throws.
 * @param {unknown} raw
 * @returns {AnswerKey | null}
 */
export function parseAnswerKey(raw) {
  try {
    if (typeof raw !== 'string') return null;
    const list = JSON.parse(raw);
    if (!Array.isArray(list) || list.length !== 1) return null;
    const e = list[0];
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return null;
    const names = Object.keys(e).sort();
    const want = ['fingerprint', 'from', 'spki', 'until'];
    if (names.length !== want.length || !names.every((n, i) => n === want[i])) return null;
    const fp = e.fingerprint;
    const spki = e.spki;
    const from = e.from;
    const until = e.until;
    if (typeof fp !== 'string' || !FINGERPRINT_RE.test(fp)) return null;
    if (!isSpkiText(spki) || !isRealDay(from) || until !== null) return null;
    return { fingerprint: fp, spki, from, until: null };
  } catch {
    return null;
  }
}

/** The map head, `fmt` "none", `attStmt` {} and the key `authData`, all before the byte string's own length. */
const REGISTRATION_HEAD = Uint8Array.from([0xa3, 0x63, 0x66, 0x6d, 0x74, 0x64, 0x6e, 0x6f, 0x6e, 0x65, 0x67, 0x61, 0x74, 0x74, 0x53, 0x74, 0x6d, 0x74, 0xa0, 0x68, 0x61, 0x75, 0x74, 0x68, 0x44, 0x61, 0x74, 0x61]);
/** The ES256 key's canonical bytes up to `x`'s first byte, and the two heads that follow `x` and `y`'s start. */
const REGISTRATION_COSE_HEAD = Uint8Array.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]);
const REGISTRATION_COSE_Y = Uint8Array.from([0x22, 0x58, 0x20]);

/**
 * The registration's own data in its one fixed shape and nothing else: a CBOR map of `fmt` "none", `attStmt` {} and
 * `authData` (each length minimal and definite); `authData` with the attested credential data (AT set, ED clear, a credential
 * id of 1 to 1023 bytes) and then exactly a P-256 COSE key of kind -7 with two 32-byte coordinates, and nothing after it.
 * Gives the key's encoding and a copy of `authData`. Only the encoding of the point is checked, not that it is on the curve.
 * Anything else, including input that is not a real `Uint8Array`, is null. Never throws.
 * @param {Uint8Array} attestationObject
 * @returns {{ authData: Uint8Array, spki: Uint8Array } | null}
 */
export function readRegistration(attestationObject) {
  try {
    if (!(attestationObject instanceof Uint8Array) || !ArrayBuffer.isView(attestationObject) || TYPED_ARRAY_NAME.call(attestationObject) !== 'Uint8Array') return null;
    const b = new Uint8Array(attestationObject);
    const head = REGISTRATION_HEAD.length;
    if (b.length < head + 2) return null;
    for (let i = 0; i < head; i++) if (b[i] !== REGISTRATION_HEAD[i]) return null;
    let size;
    let at;
    if (b[head] === 0x58) {
      size = b[head + 1];
      at = head + 2;
      if (size < 24) return null;
    } else if (b[head] === 0x59 && b.length >= head + 3) {
      size = (b[head + 1] << 8) | b[head + 2];
      at = head + 3;
      if (size < 256) return null;
    } else return null;
    if (b.length !== at + size) return null;
    const authData = b.slice(at);
    if (authData.length < 55) return null;
    const flags = authData[32];
    if ((flags & 0x40) === 0) return null;
    if ((flags & 0x80) !== 0) return null;
    const idLength = (authData[53] << 8) | authData[54];
    if (idLength < 1 || idLength > 1023) return null;
    const cose = 55 + idLength;
    if (authData.length !== cose + 77) return null;
    for (let i = 0; i < REGISTRATION_COSE_HEAD.length; i++) if (authData[cose + i] !== REGISTRATION_COSE_HEAD[i]) return null;
    for (let i = 0; i < REGISTRATION_COSE_Y.length; i++) if (authData[cose + 42 + i] !== REGISTRATION_COSE_Y[i]) return null;
    const raw65 = new Uint8Array(65);
    raw65[0] = 0x04;
    raw65.set(authData.subarray(cose + 10, cose + 42), 1);
    raw65.set(authData.subarray(cose + 45, cose + 77), 33);
    const spki = rawP256ToSpki(raw65);
    if (spki === null) return null;
    return { authData, spki };
  } catch {
    return null;
  }
}

/**
 * The one entry of a key file in use on a day: from its `from` day up to the day before its `until`, or with no end
 * while `until` is null. The whole list counts as no key (null for every day) if any entry has a bad `spki`, a `from`
 * that is not a real day, or an `until` that is neither null nor a real day after `from`, or if any two entries are in
 * use on one day (two with `until` null included). A day no entry covers is null for that day only. Never throws.
 * @param {KeyFileEntry[]} keys
 * @param {string} day
 * @returns {KeyFileEntry | null}
 */
export function keyForDay(keys, day) {
  try {
    if (!Array.isArray(keys) || !isRealDay(day)) return null;
    /** @type {KeyFileEntry[]} */
    const list = [];
    for (const e of Array.from(keys)) {
      if (e === null || typeof e !== 'object' || Array.isArray(e)) return null;
      const spki = e.spki;
      const from = e.from;
      const until = e.until;
      if (!isSpkiText(spki) || !isRealDay(from)) return null;
      if (until !== null && (!isRealDay(until) || until <= from)) return null;
      list.push({ spki, from, until });
    }
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        if ((b.until === null || a.from < b.until) && (a.until === null || b.from < a.until)) return null;
      }
    }
    return list.find((e) => e.from <= day && (e.until === null || day < e.until)) ?? null;
  } catch {
    return null;
  }
}

/**
 * Every check of a passkey registration over a challenge the caller already has, in a fixed order; the first that
 * fails gives its reason. Each of the three fields and the two wanted values is read once, into a local. When the page
 * sends its own `spki`, it must equal, byte for byte, the key read out of the registration's own data. It never throws:
 * a throw gives the step it happened in. Gives the key read out of the registration, which is the one to keep.
 * @param {{ clientDataJSON: string, attestationObject: string, spki: string | null }} r
 * @param {{ hostname: string, challenge: Uint8Array }} want
 * @param {Sha256} sha256
 * @returns {Promise<{ ok: true, spki: Uint8Array } | { ok: false, reason: typeof ASSERTION_FAILS[number] }>}
 */
export async function checkRegistration(r, want, sha256) {
  /** @type {typeof ASSERTION_FAILS[number]} */
  let step = 'encoding';
  /** @param {typeof ASSERTION_FAILS[number]} reason */
  const refuse = (reason) => ({ ok: /** @type {const} */ (false), reason });
  try {
    const clientText = r.clientDataJSON;
    const attestationText = r.attestationObject;
    const pageKeyText = r.spki;
    const hostname = want.hostname;
    const givenChallenge = want.challenge;

    if (typeof clientText !== 'string' || typeof attestationText !== 'string') return refuse('encoding');
    if (pageKeyText !== null && typeof pageKeyText !== 'string') return refuse('encoding');
    const clientBytes = base64urlDecode(clientText);
    const attestation = base64urlDecode(attestationText);
    const pageKey = pageKeyText === null ? null : base64urlDecode(pageKeyText);
    if (clientBytes === null || attestation === null || (pageKeyText !== null && pageKey === null)) return refuse('encoding');
    const checked = checkClientData(clientBytes, 'webauthn.create', { challenge: givenChallenge, hostname }, (s) => { step = s; });
    if (isRefusal(checked)) return refuse(checked.reason);
    step = 'key';
    const read = readRegistration(attestation);
    if (read === null) return refuse('key');
    const bad = await checkAuthenticatorData(read.authData, hostname, sha256, (s) => { step = s; });
    if (bad !== null) return refuse(bad);
    step = 'key';
    if (pageKey !== null) {
      if (pageKey.length !== read.spki.length) return refuse('key');
      for (let i = 0; i < pageKey.length; i++) if (pageKey[i] !== read.spki[i]) return refuse('key');
    }
    return { ok: true, spki: read.spki };
  } catch {
    return refuse(step);
  }
}

// ---- heavy/proof.js ----
// @ts-check
// The proof of a heavy approval: what is signed, and every check a signed approval must pass. Plain JavaScript.
// Its only dependency is the shared contract; hashing and signature checks are passed in, so one text runs under
// WebCrypto and under Node. heavy/join.ts copies this file after the contract into one file with no imports.

/** @typedef {(bytes: Uint8Array) => Promise<Uint8Array>} ProofSha256 */
/** @typedef {(spki: Uint8Array, der: Uint8Array, message: Uint8Array) => Promise<boolean>} ProofVerifyDer */
/** @typedef {{ id: string, project: string, action: string, params: Record<string, string>, text: string[], textHash: string, from: string, authenticatorData: string, clientDataJSON: string, signature: string }} Approval */
/** @typedef {{ id: string, kind: 'decision' | 'run', params: string[], lifetimeMs: number }} PinnedAction */
/** @typedef {{ hostname: string, spki: string, project: string, actions: PinnedAction[], only: string | null }} Pins */
/** @typedef {{ sha256: ProofSha256, verifyDer: ProofVerifyDer, now: number, used: (a: Approval) => boolean, expectedText: (a: Approval) => Promise<string[] | null>, own: (a: Approval) => boolean }} Deps */

// A change to the approval format raises this; a change elsewhere in the contract does not.
export const PROOF_FORMAT = 1;
export const ACTION_ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
export const MAX_LIFETIME_MS = 86_400_000;
export const SKEW_MS = 300_000;
export const HEAVY_HOLD_MS = 60_000;
export const MAX_LINE = 8000;
export const MAX_LINES = 40;
export const MAX_TEXT_BYTES = 16_384;
export const PROOF_CHECKS = Object.freeze(['shape', 'signature', 'project', 'action', 'text', 'time', 'used', 'own']);

// The display's own rule for a project id (format/display.ts); a test holds the two the same.
export const PROJECT_ID_RE = /^[a-z0-9][a-z0-9._#-]{0,95}$/;
const GROUP_RE = /^[A-Za-z0-9._#-]{1,128}$/;
const PARAM_VALUE_RE = /^[A-Za-z0-9._#-]{1,128}$/;
const PARAM_KEY_RE = /^[a-z][a-z0-9]{0,31}$/;
const MAX_TITLE = 200;
const ENTRY_KEYS = ['action', 'group', 'key', 'params', 'project', 'text', 'title'];
const APPROVAL_KEYS = ['action', 'authenticatorData', 'clientDataJSON', 'from', 'id', 'params', 'project', 'signature', 'text', 'textHash'];

/** @param {string} s */
const utf8 = (s) => new TextEncoder().encode(s);

/** @param {Uint8Array} bytes */
function toHex(bytes) {
  let out = '';
  for (const b of bytes) out += (b < 16 ? '0' : '') + b.toString(16);
  return out;
}

/**
 * Whether the value is a plain object: made by an object literal or JSON, with no other prototype.
 * @param {unknown} v
 * @returns {v is Record<string, unknown>}
 */
function isPlain(v) {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * The text of a value made of strings, arrays and plain objects only: keys sorted by code unit, no spaces.
 * Anything else throws a TypeError.
 * @param {unknown} v
 * @returns {string}
 */
export function canonical(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) {
    const parts = [];
    for (let i = 0; i < v.length; i++) parts.push(canonical(v[i]));
    return '[' + parts.join(',') + ']';
  }
  if (isPlain(v)) {
    const keys = Object.keys(v).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  }
  throw new TypeError('canonical takes strings, arrays and plain objects only');
}

/**
 * @param {string} project
 * @param {string} action
 * @param {Record<string, string>} params
 * @param {ProofSha256} sha256
 * @returns {Promise<string>}
 */
export async function heavyKey(project, action, params, sha256) {
  return toHex(await sha256(utf8(canonical(['heavy', project, action, params]))));
}

/**
 * @param {string} project
 * @param {string} action
 * @param {Record<string, string>} params
 * @param {string[]} text
 * @param {ProofSha256} sha256
 * @returns {Promise<string>}
 */
export async function textHash(project, action, params, text, sha256) {
  return toHex(await sha256(utf8(canonical(['heavy', project, action, params, text]))));
}

/**
 * The text a passkey signs, by hash, to approve one item.
 * @param {string} id
 * @param {string} project
 * @param {string} action
 * @param {string} hash
 * @param {string} from
 * @returns {string}
 */
export function approvalText(id, project, action, hash, from) {
  return canonical(['approve', id, project, action, hash, from]);
}

/**
 * The text a passkey signs, by hash, to resume a paused project. Its first element differs from an approval's.
 * @param {string} id
 * @param {string} project
 * @param {string} from
 * @returns {string}
 */
export function resumeText(id, project, from) {
  return canonical(['resume', id, project, from]);
}

/**
 * Null when the value is 1 to MAX_LINES non-empty strings of at most MAX_LINE characters, none barred, together
 * at most MAX_TEXT_BYTES of UTF-8. Otherwise the reason: lines, line-length, text-size or barred.
 * @param {unknown} text
 * @returns {string | null}
 */
export function checkLines(text) {
  if (!Array.isArray(text) || text.length < 1 || text.length > MAX_LINES) return 'lines';
  for (let i = 0; i < text.length; i++) if (typeof text[i] !== 'string' || text[i].length === 0) return 'lines';
  for (let i = 0; i < text.length; i++) if (text[i].length > MAX_LINE) return 'line-length';
  let bytes = 0;
  for (let i = 0; i < text.length; i++) bytes += utf8(text[i]).length;
  if (bytes > MAX_TEXT_BYTES) return 'text-size';
  for (let i = 0; i < text.length; i++) if (hasBarred(text[i])) return 'barred';
  return null;
}

/**
 * Whether the value is an object of 1 to 8 strings, with keys and values of the allowed forms.
 * @param {unknown} p
 * @returns {boolean}
 */
function paramsOk(p) {
  if (!isPlain(p)) return false;
  const keys = Object.keys(p);
  if (keys.length < 1 || keys.length > 8) return false;
  for (const k of keys) {
    const v = p[k];
    if (!PARAM_KEY_RE.test(k) || typeof v !== 'string' || !PARAM_VALUE_RE.test(v)) return false;
  }
  return true;
}

/**
 * @param {string[]} a
 * @param {string[]} b
 */
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Checks a display entry by shape only: the exact key set, and each field's form. The key is not recomputed.
 * Null, or the reason: keys, key, project, action, group, params, title, lines, line-length, text-size or barred.
 * @param {unknown} e
 * @returns {string | null}
 */
export function checkHeavyEntry(e) {
  try {
    if (!isPlain(e) || !sameList(Object.keys(e).sort(), ENTRY_KEYS)) return 'keys';
    if (typeof e.key !== 'string' || !HEX64_RE.test(e.key)) return 'key';
    if (typeof e.project !== 'string' || !PROJECT_ID_RE.test(e.project)) return 'project';
    if (typeof e.action !== 'string' || !ACTION_ID_RE.test(e.action)) return 'action';
    if (typeof e.group !== 'string' || !GROUP_RE.test(e.group)) return 'group';
    if (!paramsOk(e.params)) return 'params';
    if (typeof e.title !== 'string' || e.title.length < 1 || e.title.length > MAX_TITLE) return 'title';
    const lines = checkLines(e.text);
    if (lines !== null) return lines;
    if (hasBarred(e.title)) return 'barred';
    return null;
  } catch {
    return 'keys';
  }
}

/**
 * Whether the text is a canonical ISO time: it reads as a date and writes back as the same text.
 * @param {unknown} s
 * @returns {boolean}
 */
function isoOk(s) {
  return typeof s === 'string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
}

/**
 * A copy of a plain object read from its own data properties only: an accessor, a hidden or symbol key, or a
 * descriptor that is not a data one gives null. Nothing is read twice, so a value cannot change between reads.
 * @param {unknown} p
 * @returns {Record<string, unknown> | null}
 */
function copyParams(p) {
  if (!isPlain(p)) return null;
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const k of Reflect.ownKeys(p)) {
    if (typeof k !== 'string') return null;
    const d = Object.getOwnPropertyDescriptor(p, k);
    if (d === undefined || !Object.hasOwn(d, 'value') || d.enumerable !== true) return null;
    Object.defineProperty(out, k, { value: d.value, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/**
 * A copy of an array read from its own data properties only, as copyParams reads an object.
 * @param {unknown} t
 * @returns {unknown[] | null}
 */
function copyLines(t) {
  if (!Array.isArray(t)) return null;
  const ld = Object.getOwnPropertyDescriptor(t, 'length');
  if (ld === undefined || !Object.hasOwn(ld, 'value')) return null;
  const n = ld.value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_LINES) return null;
  if (Reflect.ownKeys(t).length !== n + 1) return null;
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = Object.getOwnPropertyDescriptor(t, String(i));
    if (d === undefined || !Object.hasOwn(d, 'value') || d.enumerable !== true) return null;
    out.push(d.value);
  }
  return out;
}

/**
 * Reads an approval's own data properties only, checks each field's form, and gives a frozen copy, or null.
 * Never throws.
 * @param {unknown} raw
 * @returns {Approval | null}
 */
export function parseApproval(raw) {
  try {
    if (!isPlain(raw)) return null;
    if (!sameList(Reflect.ownKeys(raw).map(String).sort(), APPROVAL_KEYS)) return null;
    /** @type {Record<string, unknown>} */
    const v = {};
    for (const k of APPROVAL_KEYS) {
      const d = Object.getOwnPropertyDescriptor(raw, k);
      if (d === undefined || !Object.hasOwn(d, 'value')) return null;
      v[k] = d.value;
    }
    if (typeof v.id !== 'string' || !ANSWER_ID_RE.test(v.id)) return null;
    if (typeof v.project !== 'string' || !PROJECT_ID_RE.test(v.project)) return null;
    if (typeof v.action !== 'string' || !ACTION_ID_RE.test(v.action)) return null;
    const paramsCopy = copyParams(v.params);
    const textCopy = copyLines(v.text);
    if (paramsCopy === null || !paramsOk(paramsCopy)) return null;
    if (textCopy === null || checkLines(textCopy) !== null) return null;
    if (typeof v.textHash !== 'string' || !HEX64_RE.test(v.textHash)) return null;
    if (!isoOk(v.from)) return null;
    for (const k of ['authenticatorData', 'clientDataJSON', 'signature']) {
      const s = v[k];
      if (typeof s !== 'string' || s.length === 0 || base64urlDecode(s) === null) return null;
    }
    const params = Object.freeze(/** @type {Record<string, string>} */ (paramsCopy));
    const text = Object.freeze(/** @type {string[]} */ (textCopy));
    return /** @type {Approval} */ (
      Object.freeze({
        id: v.id,
        project: v.project,
        action: v.action,
        params,
        text,
        textHash: v.textHash,
        from: v.from,
        authenticatorData: v.authenticatorData,
        clientDataJSON: v.clientDataJSON,
        signature: v.signature,
      })
    );
  } catch {
    return null;
  }
}

/**
 * Every check of a signed approval, in the order of PROOF_CHECKS. The first that fails gives its name. Never
 * throws: a throw anywhere, from a callback too, ends with the check in progress.
 * @param {unknown} raw
 * @param {Pins} pins
 * @param {Deps} deps
 * @returns {Promise<{ ok: true, approval: Approval } | { ok: false, check: string }>}
 */
export async function proveApproval(raw, pins, deps) {
  let step = 'shape';
  /** @param {string} check */
  const fail = (check) => ({ ok: /** @type {const} */ (false), check });
  try {
    const a = parseApproval(raw);
    if (a === null) return fail('shape');

    step = 'signature';
    const challenge = await deps.sha256(utf8(approvalText(a.id, a.project, a.action, a.textHash, a.from)));
    const spki = /** @type {Uint8Array} */ (base64urlDecode(pins.spki));
    const signed = await verifyPasskeyOver(a, { hostname: pins.hostname, challenge, spki }, { sha256: deps.sha256, verifyDer: deps.verifyDer });
    if (signed.ok !== true) return fail('signature');

    step = 'project';
    if (a.project !== pins.project) return fail('project');

    step = 'action';
    if (pins.only !== null && a.action !== pins.only) return fail('action');
    const declared = pins.actions.find((x) => x.id === a.action);
    if (declared === undefined) return fail('action');
    if (!sameList(Object.keys(a.params).sort(), declared.params.slice().sort())) return fail('action');

    step = 'text';
    if ((await textHash(a.project, a.action, a.params, a.text, deps.sha256)) !== a.textHash) return fail('text');
    const expected = await deps.expectedText(a);
    if (expected === null || !sameList(expected, a.text)) return fail('text');

    step = 'time';
    const from = Date.parse(a.from);
    const life = declared.lifetimeMs;
    if (typeof deps.now !== 'number' || !Number.isFinite(deps.now)) return fail('time');
    if (!Number.isFinite(from) || typeof life !== 'number' || !Number.isFinite(life) || life <= 0) return fail('time');
    if (from > deps.now + SKEW_MS || deps.now > from + life || life > MAX_LIFETIME_MS) return fail('time');

    step = 'used';
    if ((await deps.used(a)) !== false) return fail('used');

    step = 'own';
    if ((await deps.own(a)) !== true) return fail('own');

    return { ok: true, approval: a };
  } catch {
    return fail(step);
  }
}
