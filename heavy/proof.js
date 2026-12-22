// @ts-check
// The proof of a heavy approval: what is signed, and every check a signed approval must pass. Plain JavaScript.
// Its only dependency is the shared contract; hashing and signature checks are passed in, so one text runs under
// WebCrypto and under Node. heavy/join.ts copies this file after the contract into one file with no imports.
import { ANSWER_ID_RE, HEX64_RE, base64urlDecode, hasBarred, verifyPasskeyOver } from '../format/contract.js';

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
