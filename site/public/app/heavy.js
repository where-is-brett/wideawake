// @ts-check
// The page's heavy logic, with no screens: approving one heavy item with the passkey, withdrawing it, and grouping
// entries into one card each. Every function takes its calls as `deps`; nothing here reads a global.
// The approval is signed by the passkey alone, over the text of the lines the person was shown.

import { ANSWER_ID_RE, base64urlEncode } from './contract.js';
import { SKEW_MS, approvalText, checkLines, textHash } from './heavy-proof.js';

/** @typedef {import('../../../format/display.ts').HeavyEntry} HeavyEntry */
/** @typedef {{ post: (url: string, body: object) => Promise<{ status: number, body: unknown }>, sha256: (bytes: Uint8Array) => Promise<Uint8Array>, credentials: { get: (o: object) => Promise<unknown> }, now: () => number }} HeavyDeps */
/** @typedef {{ ok: true, id: string, holdUntil: string } | { ok: false, reason: string }} Approved */

const GET_TIMEOUT_MS = 60_000;

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function isPlain(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** @param {unknown} v @returns {v is Function} */
const isFn = (v) => typeof v === 'function';

/** @param {unknown} d @returns {d is HeavyDeps} */
function depsOk(d) {
  return isPlain(d) && isFn(d.post) && isFn(d.sha256) && isFn(d.now) && isPlain(d.credentials) && isFn(d.credentials.get);
}

/**
 * The reason a refused reply gives: its body's string `reason` or `error`, else 'site'.
 * @param {{ status: number, body: unknown }} res
 * @returns {string}
 */
function reasonOf(res) {
  const b = res.body;
  if (isPlain(b)) {
    if (typeof b.reason === 'string') return b.reason;
    if (typeof b.error === 'string') return b.error;
  }
  return 'site';
}

/** @param {unknown} buf @returns {string | null} */
function b64Of(buf) {
  if (ArrayBuffer.isView(buf)) return base64urlEncode(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
  if (Object.prototype.toString.call(buf) === '[object ArrayBuffer]') return base64urlEncode(new Uint8Array(/** @type {ArrayBuffer} */ (buf)));
  return null;
}

/**
 * Asks the site for a call, and gives its reply, or null if the call rejected.
 * @param {HeavyDeps} deps
 * @param {string} url
 * @param {object} body
 * @returns {Promise<{ status: number, body: unknown } | null>}
 */
async function ask(deps, url, body) {
  try {
    const res = await deps.post(url, body);
    return isPlain(res) && typeof res.status === 'number' ? res : null;
  } catch {
    return null;
  }
}

/**
 * Approves one heavy item: the lines drawn must be the entry's text; the site gives fresh ids; the passkey signs the
 * approval text over the hash of the drawn lines; the site is given the assertion.
 * @param {HeavyEntry} entry
 * @param {string[]} drawn the lines as they were drawn on the screen
 * @param {HeavyDeps} deps
 * @returns {Promise<Approved>}
 */
export async function approveHeavy(entry, drawn, deps) {
  if (!depsOk(deps)) return { ok: false, reason: 'session' };
  if (!isPlain(entry) || typeof entry.key !== 'string' || typeof entry.project !== 'string' || typeof entry.action !== 'string' || !isPlain(entry.params) || !Array.isArray(entry.text)) {
    return { ok: false, reason: 'session' };
  }
  // One read of everything that is signed, before the first await: the lines drawn (copied once, then checked), and
  // the entry's key, project, action and params. Only these copies are used from here on.
  const lines = Array.isArray(drawn) ? drawn.slice() : null;
  const text = entry.text;
  const key = entry.key;
  const project = entry.project;
  const action = entry.action;
  const params = /** @type {Record<string, string>} */ ({ ...entry.params });
  if (lines === null || lines.length !== text.length || !lines.every((line, i) => typeof line === 'string' && line === text[i]) || checkLines(lines) !== null) {
    return { ok: false, reason: 'drawn' };
  }

  const ids = await ask(deps, '/api/heavy/ids', { key });
  if (ids === null) return { ok: false, reason: 'site' };
  if (ids.status !== 201) return { ok: false, reason: reasonOf(ids) };
  const got = ids.body;
  if (!isPlain(got)) return { ok: false, reason: 'site' };
  const { id, from, rpId } = got;
  if (typeof id !== 'string' || !ANSWER_ID_RE.test(id)) return { ok: false, reason: 'site' };
  // The Mac refuses a `from` that is not the canonical form, so it is not worth a prompt.
  if (typeof from !== 'string' || !Number.isFinite(Date.parse(from)) || new Date(from).toISOString() !== from) return { ok: false, reason: 'site' };
  if (typeof rpId !== 'string' || rpId === '') return { ok: false, reason: 'site' };

  const nowMs = deps.now();
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs) || Math.abs(Date.parse(from) - nowMs) > SKEW_MS) return { ok: false, reason: 'clock' };

  /** @type {string} */
  let hash;
  /** @type {Uint8Array} */
  let challenge;
  try {
    hash = await textHash(project, action, params, lines, deps.sha256);
    challenge = await deps.sha256(new TextEncoder().encode(approvalText(id, project, action, hash, from)));
  } catch {
    return { ok: false, reason: 'site' };
  }

  /** @type {unknown} */
  let cred;
  try {
    cred = await deps.credentials.get({ publicKey: { challenge, rpId, userVerification: 'required', timeout: GET_TIMEOUT_MS } });
  } catch {
    return { ok: false, reason: 'cancelled' };
  }
  const r = isPlain(cred) && isPlain(cred.response) ? cred.response : null;
  const authenticatorData = r === null ? null : b64Of(r.authenticatorData);
  const clientDataJSON = r === null ? null : b64Of(r.clientDataJSON);
  const signature = r === null ? null : b64Of(r.signature);
  if (authenticatorData === null || clientDataJSON === null || signature === null) return { ok: false, reason: 'cancelled' };

  const res = await ask(deps, '/api/heavy/approve', { id, key, text: lines, textHash: hash, authenticatorData, clientDataJSON, signature });
  if (res === null) return { ok: false, reason: 'site' };
  if (res.status === 201) {
    const b = res.body;
    if (isPlain(b) && b.id === id && typeof b.holdUntil === 'string') return { ok: true, id, holdUntil: b.holdUntil };
    return { ok: false, reason: 'site' };
  }
  if (res.status === 422) return { ok: false, reason: isPlain(res.body) && typeof res.body.reason === 'string' ? res.body.reason : 'site' };
  return { ok: false, reason: reasonOf(res) };
}

/**
 * Takes an approval back during its hold.
 * @param {string} id
 * @param {HeavyDeps} deps
 * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
 */
export async function withdrawHeavy(id, deps) {
  if (!depsOk(deps) || typeof id !== 'string' || !ANSWER_ID_RE.test(id)) return { ok: false, reason: 'session' };
  const res = await ask(deps, '/api/heavy/withdraw', { id });
  if (res === null) return { ok: false, reason: 'site' };
  if (res.status === 204) return { ok: true };
  if (res.status === 409 && isPlain(res.body) && res.body.reason === 'late') return { ok: false, reason: 'late' };
  return { ok: false, reason: reasonOf(res) };
}

/**
 * Groups entries (in display order) into one card each. Reads nothing but key, group, title and text.
 * @param {HeavyEntry[]} items
 * @returns {{ groupKey: string, title: string, question: string[], options: { key: string, words: string[] }[] }[]}
 */
export function heavyGroups(items) {
  if (!Array.isArray(items)) return [];
  /** @type {Map<string, { key: string, title: string, text: string[] }[]>} */
  const byGroup = new Map();
  for (const it of items) {
    if (!isPlain(it) || typeof it.key !== 'string' || typeof it.group !== 'string' || typeof it.title !== 'string') continue;
    const text = it.text;
    if (!Array.isArray(text) || !text.every((l) => typeof l === 'string')) continue;
    const list = byGroup.get(it.group) ?? [];
    list.push({ key: it.key, title: it.title, text: /** @type {string[]} */ (text) });
    byGroup.set(it.group, list);
  }
  return [...byGroup].map(([groupKey, list]) => {
    let n = 0;
    const first = list[0].text;
    while (n < first.length && list.every((e) => n < e.text.length && e.text[n] === first[n])) n++;
    let start = list[0].title;
    for (const e of list) {
      let i = 0;
      while (i < start.length && i < e.title.length && start[i] === e.title[i]) i++;
      start = start.slice(0, i);
    }
    const cut = start.lastIndexOf(':');
    const title = cut >= 0 && start.slice(0, cut).trim() !== '' ? start.slice(0, cut).trim() : list[0].title;
    return { groupKey, title, question: first.slice(0, n), options: list.map((e) => ({ key: e.key, words: e.text.slice(n) })) };
  });
}
