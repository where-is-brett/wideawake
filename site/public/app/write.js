// @ts-check
// The page's writes: hold, lift and send. Every write is same-origin JSON; the browser sets Origin.

/** @typedef {import('./router.js').Fetcher} Fetcher */
/** @typedef {'screened' | 'gone' | 'refused' | 'origin' | 'type' | 'failed'} FailReason */
/** @typedef {{ ok: true } | { ok: false, reason: FailReason }} WriteResult */
/** @typedef {{ hold(item: string): Promise<WriteResult>, lift(item: string): Promise<WriteResult>, send(item: string, text: string): Promise<WriteResult>, refresh(): Promise<void> }} Actions */

export const WRITE_TIMEOUT_MS = 15000;

/**
 * The sign-in has ended: the gate answered 403 or 401, or redirected (a manual redirect comes back opaque).
 * A thrown fetch, a timeout and any 5xx are not this.
 * @param {{ status: number, type?: string } | null | undefined} res
 */
export function endedSignIn(res) {
  return !!res && (res.status === 403 || res.status === 401 || res.type === 'opaqueredirect');
}

/**
 * The check a 403 names: only the exact body {"refused":"origin"} or {"refused":"type"}.
 * @param {unknown} body
 * @returns {'origin' | 'type' | null}
 */
function namedRefusal(body) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  const value = /** @type {Record<string, unknown>} */ (body).refused;
  if (keys.length !== 1 || keys[0] !== 'refused') return null;
  return value === 'origin' || value === 'type' ? value : null;
}

/**
 * @param {Fetcher} fetcher
 * @param {() => Promise<void>} after called once after each write the site took, and once after a 404, so the buttons go at once
 * @returns {Actions}
 */
export function makeActions(fetcher, after) {
  /** Runs the refresh after the caller has the result, so a sent draft is cleared before any redraw; a failing refresh never touches the result. */
  const later = () => {
    setTimeout(() => {
      void Promise.resolve().then(after).catch(() => {});
    }, 0);
  };

  /** @param {string} method @param {string} path @param {string} [body] @returns {Promise<WriteResult>} */
  async function write(method, path, body) {
    const controller = new AbortController();
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, WRITE_TIMEOUT_MS);
    });
    /** @type {number | null} */
    let status = null;
    let ended = false;
    /** @type {'origin' | 'type' | null} */
    let named = null;
    try {
      /** @type {Record<string, unknown>} */
      const init = {
        method,
        credentials: 'same-origin',
        mode: 'same-origin',
        redirect: 'manual',
        // WebKit gives a non-GET the origin "null" under the site's no-referrer policy; same-origin keeps the real one.
        referrerPolicy: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
      };
      if (body !== undefined) init.body = body;
      const res = await Promise.race([fetcher(path, init), timeout]);
      status = res ? res.status : null;
      ended = endedSignIn(res);
      if (res && res.status === 403 && res.type !== 'opaqueredirect') named = namedRefusal(await Promise.race([res.json().catch(() => null), timeout]));
    } catch {
      status = null;
    } finally {
      clearTimeout(timer);
    }
    if (status === 201 || status === 204) {
      later();
      return { ok: true };
    }
    if (status === 404) {
      later();
      return { ok: false, reason: 'gone' };
    }
    if (status === 422) return { ok: false, reason: 'screened' };
    if (named !== null) return { ok: false, reason: named };
    if (ended) return { ok: false, reason: 'refused' };
    return { ok: false, reason: 'failed' };
  }
  return {
    hold: (item) => write('PUT', '/api/holds/' + encodeURIComponent(item)),
    lift: (item) => write('DELETE', '/api/holds/' + encodeURIComponent(item)),
    send: (item, text) => write('POST', '/api/chat/' + encodeURIComponent(item), JSON.stringify({ text })),
    // Runs `after` once, at once; resolves when it settles, and never rejects. It writes nothing and asks nothing of its own.
    refresh: async () => {
      try {
        await after();
      } catch {
        // a failing refresh is the router's to show
      }
    },
  };
}

const SEND = {
  screened: 'Not sent: it looks like it holds an email address or a phone number. Take that out and send it again.',
  gone: 'Not sent: this decision is no longer on the dashboard.',
  refused: 'Not sent: the dashboard turned it away. Reload the page to sign in again, then send it.',
  origin: 'Not sent: the dashboard turned this request away (origin check). Your sign-in is fine. Copy your message.',
  type: 'Not sent: the dashboard turned this request away (type check). Your sign-in is fine. Copy your message.',
  failed: "Not sent: couldn't reach the dashboard. Your message is still here. Try again.",
};
const HOLD = {
  gone: 'This decision is no longer on the dashboard.',
  refused: 'The dashboard turned it away. Reload the page to sign in again.',
  origin: 'The dashboard turned this request away (origin check). Your sign-in is fine.',
  type: 'The dashboard turned this request away (type check). Your sign-in is fine.',
  failed: "Couldn't reach the dashboard. Try again.",
};

/** @param {'send' | 'hold' | 'lift'} kind @param {FailReason} reason @returns {string} */
export function failureText(kind, reason) {
  if (kind === 'send') return SEND[reason];
  return reason === 'screened' ? HOLD.failed : HOLD[reason];
}
