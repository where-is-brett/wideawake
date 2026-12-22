// @ts-check
// The page's one fetch. A locked /api call is signed with the visit's session key; an open call, or any other path, goes out at once.

import { LOCK_HEADER, isOpenRoute } from './contract.js';
import { apiPath, pageProject } from './project-path.js';
import { VisitKey } from './visit-key.js';

/** @type {Set<(reason: string) => void>} */
const refusalListeners = new Set();

/**
 * The reason of a locked refusal: a 401 whose JSON is exactly `{refused:'locked', reason}`. Reads a clone.
 * @param {Response} res
 * @returns {Promise<{ reason: string } | null>}
 */
export async function lockedRefusal(res) {
  try {
    if (res.status !== 401) return null;
    const body = await res.clone().json();
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
    const keys = Object.keys(body);
    if (keys.length !== 2 || !keys.includes('refused') || !keys.includes('reason')) return null;
    if (body.refused !== 'locked' || typeof body.reason !== 'string') return null;
    return { reason: body.reason };
  } catch {
    return null;
  }
}

/**
 * @param {(reason: string) => void} listener
 * @returns {() => void}
 */
export function onLockedRefusal(listener) {
  refusalListeners.add(listener);
  return () => {
    refusalListeners.delete(listener);
  };
}

/** @param {unknown} body @returns {Promise<Uint8Array>} */
async function bodyBytes(body) {
  if (body === undefined || body === null) return new Uint8Array(0);
  if (typeof body === 'string') return new TextEncoder().encode(body);
  return new Uint8Array(await new Response(/** @type {BodyInit} */ (body)).arrayBuffer());
}

/**
 * @param {string} url
 * @param {RequestInit} [init]
 * @returns {Promise<Response>}
 */
export function pageFetch(url, init) {
  const method = String(init?.method ?? 'GET').toUpperCase();
  const target = new URL(url, location.href);
  if (!target.pathname.startsWith('/api/')) return globalThis.fetch(url, init);
  const project = pageProject();
  // With no project the call is exactly today's: the url as given.
  const sent = project === null ? url : apiPath(target.pathname, project) + target.search;
  if (isOpenRoute(method, target.pathname)) return globalThis.fetch(sent, init);
  return lockedCall(sent, init, method, project === null ? target.pathname + target.search : sent);
}

/** @param {string} url @param {RequestInit | undefined} init @param {string} method @param {string} signedPath the path and query the lock signs, the same as the url sent */
async function lockedCall(url, init, method, signedPath) {
  const bytes = await bodyBytes(init?.body);
  const signed = await VisitKey.signRequest(method, signedPath, bytes);
  /** @type {RequestInit | undefined} */
  let sent = init;
  if (signed !== null) {
    const headers = new Headers(init?.headers);
    headers.set(LOCK_HEADER, signed);
    sent = { ...init, headers };
  }
  const res = await globalThis.fetch(url, sent);
  const refusal = await lockedRefusal(res);
  if (refusal !== null) {
    for (const listener of [...refusalListeners]) {
      try {
        listener(refusal.reason);
      } catch {
        // a listener never breaks the call
      }
    }
  }
  return res;
}
