// The session-side client of the guard. Plain JavaScript with node built-ins only, so a project can copy this one file.
// It asks the guard to sign a landing by putting a request and its bundle into the inbox, then waits for the
// guard's signed answer in the outbox. It trusts nothing it reads except what verifies under the pinned public key.
import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { copyFileSync, constants, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The folder the guard's root-owned pins live in, for a project. */
export const GUARD_PIN_DIR = (/** @type {string} */ project) => '/Library/Wideawake/' + project + '/pins';

/** True when the pin folder is there, false only when it is not (ENOENT). Any other error is thrown. */
export function guardInstalled(/** @type {string} */ pinDir) {
  try {
    statSync(pinDir);
    return true;
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return false;
    throw e;
  }
}

// The order of the P-256 group, and half of it: a signature must be in the low-S form.
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const HALF_N = P256_N >> 1n;
const HEX40 = /^[0-9a-f]{40}$/;

/** @param {unknown} f */
function fieldOk(f) {
  if (typeof f === 'string') return true;
  if (typeof f === 'number' && Number.isSafeInteger(f)) return true;
  return Array.isArray(f) && f.every(fieldOk);
}

/**
 * True only for {line, sig} whose sig is a canonical base64url, 64-byte (r||s), low-S ECDSA P-256 / SHA-256 signature
 * over the UTF-8 of JSON.stringify(line), under the given public key. Never throws.
 * @param {string} pubPem
 * @param {unknown} obj
 */
export function verifyLine(pubPem, obj) {
  try {
    if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return false;
    const { line, sig } = /** @type {Record<string, unknown>} */ (obj);
    if (!Array.isArray(line) || !fieldOk(line) || typeof sig !== 'string') return false;
    const key = createPublicKey(pubPem);
    if (key.type !== 'public' || key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return false;
    const raw = Buffer.from(sig, 'base64url');
    if (raw.length !== 64 || raw.toString('base64url') !== sig) return false;
    if (BigInt('0x' + raw.subarray(32).toString('hex')) > HALF_N) return false;
    return verify('sha256', Buffer.from(JSON.stringify(line), 'utf8'), { key, dsaEncoding: 'ieee-p1363' }, raw);
  } catch {
    return false;
  }
}

/**
 * Reads outbox/<name> as a verified {line, sig}; null when it is missing, unreadable, not JSON or does not verify.
 * @param {string} outbox @param {string} name @param {string} pubPem
 */
function readVerified(outbox, name, pubPem) {
  try {
    const text = readFileSync(join(outbox, name), 'utf8');
    const obj = JSON.parse(text);
    return verifyLine(pubPem, obj) ? { line: /** @type {unknown[]} */ (obj.line), text } : null;
  } catch {
    return null;
  }
}

/** @param {string} dir @param {string} name @param {(tmp: string) => void} fill */
function placeAtomic(dir, name, fill) {
  const tmp = join(dir, `.${name}.tmp-${randomBytes(6).toString('hex')}`);
  try {
    fill(tmp);
    renameSync(tmp, join(dir, name));
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to remove
    }
    throw e;
  }
}

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Asks the guard to sign the landing of `new` over `old`, and waits for its answer.
 * The bundle goes in first, then the request, each under a dot name that the guard ignores and then renamed.
 * @param {{ inbox: string, outbox: string, pubPem: string, project: string, old: string, new: string, bundlePath: string,
 *   timeoutMs: number, now?: () => number, pollMs?: number }} a
 * @returns {Promise<{ ok: true, seq: number } | { ok: false, reason: string }>}
 */
export async function requestSignature(a) {
  const { inbox, outbox, pubPem, project, old, bundlePath, timeoutMs } = a;
  const n = a.new;
  const now = a.now ?? Date.now;
  const pollMs = a.pollMs ?? 50;
  if (!HEX40.test(old) || !HEX40.test(n)) return { ok: false, reason: 'bad-request' };
  const signedName = `signed-${n}.json`;
  const refusedName = `refused-${n}.json`;
  // A refusal already standing from an earlier attempt is not an answer to this request. (Signatures are
  // randomised, so a fresh refusal never has the same bytes.)
  const staleRefusal = readVerified(outbox, refusedName, pubPem)?.text ?? null;

  const base = n;
  placeAtomic(inbox, `${base}.bundle`, (tmp) => copyFileSync(bundlePath, tmp, constants.COPYFILE_EXCL));
  placeAtomic(inbox, `${base}.json`, (tmp) => writeFileSync(tmp, JSON.stringify({ kind: 'landing', old, new: n }), { flag: 'wx', mode: 0o644 }));

  const deadline = now() + timeoutMs;
  for (;;) {
    const signed = readVerified(outbox, signedName, pubPem);
    if (signed !== null) {
      const l = signed.line;
      if (l.length === 5 && l[0] === 'guard-signed' && l[1] === project && typeof l[2] === 'number' && l[3] === old && l[4] === n) {
        return { ok: true, seq: l[2] };
      }
    }
    const refused = readVerified(outbox, refusedName, pubPem);
    if (refused !== null && refused.text !== staleRefusal) {
      const l = refused.line;
      // Only a refusal of this very request counts: its own old, its own new.
      if (l.length === 5 && l[0] === 'guard-refused' && l[1] === project && l[2] === old && l[3] === n && typeof l[4] === 'string') {
        return { ok: false, reason: l[4] };
      }
    }
    if (now() >= deadline) return { ok: false, reason: 'timeout' };
    await sleep(pollMs);
  }
}
