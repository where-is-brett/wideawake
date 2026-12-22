// @ts-check
// The lock on the page: drawn at once from no data, opened by one Face ID tap (or, with the check off, by this window's
// device key), and drawn again when the session falls. It reads GET /api/lock alone; nothing of the dashboard is drawn here.
import { onLockedRefusal, pageFetch } from './page-fetch.js';
import { resendHeld } from './answer.js';
import { PREPARED_MAX_MS, VisitKey, makePost, noteState } from './visit-key.js';
import { PREPARED_MARGIN_MS, W36 } from './view-confirm.js';
import { renderRegister } from './view-register.js';
import { W25, keepDeviceKey } from './view-switch.js';
import { deviceKeyGet } from './device-key.js';
import { slot as switchSlot } from './slots/switch.js';
import { LOCK_CANNOT_OPEN, LOCK_EXPIRED, LOCK_NO_PASSKEY, LOCK_OWNER_ONLY, LOCK_PLAIN, LOCK_PREVIEW, LOCK_SWITCHED, lockScreen } from './view-lock.js';
import { h } from './h.js';

/** @typedef {(url: string, init?: object) => Promise<{ ok: boolean, status: number, json: () => Promise<any> }>} Fetcher */
/**
 * @typedef {{
 *   fetch?: Fetcher,
 *   credentials?: { get(o: object): Promise<any> },
 *   root?: HTMLElement,
 *   reload?: (fragment: string) => void,
 * }} LockDeps
 */

const FRAGMENT = '#locked=';
/** A prepared session is asked again when it is this old, as the card's holder does; older, it is not used. */
const RENEW_MS = PREPARED_MAX_MS - 2 * PREPARED_MARGIN_MS;

/** Counts the opens and the resets: an answer for an earlier one is dropped. */
let gen = 0;
/** @type {ReturnType<typeof setTimeout> | null} */
let renewTimer = null;
/** What the fall subscribed, taken off by a reset. @type {(() => void)[]} */
let subscribed = [];
/** The listeners of the lock while it shows (show, online), taken off when it opens or is reset. @type {(() => void)[]} */
let waiting = [];

/** Tests only: forgets the open in progress, its timer and every listener. */
export function resetLock() {
  gen++;
  clearRenew();
  for (const off of subscribed.splice(0)) off();
  for (const off of waiting.splice(0)) off();
}

function clearRenew() {
  if (renewTimer !== null) clearTimeout(renewTimer);
  renewTimer = null;
}

/** @param {unknown} v @returns {v is Record<string, any>} */
const isPlain = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The reason line of a word of the fixed set; anything else is the plain line. @param {string} word */
const lineOfWord = (word) => (word === 'expired' ? LOCK_EXPIRED : word === 'switched' ? LOCK_SWITCHED : LOCK_PLAIN);

/**
 * The reason line a `#locked=` fragment names, read against the fixed set; the fragment's own text is never drawn.
 * The fragment is then removed. Any other hash (the router's own routes) is left as it is, and gives no line.
 * @returns {string | null}
 */
function takeFragment() {
  const hash = location.hash;
  if (!hash.startsWith(FRAGMENT)) return null;
  const word = hash.slice(FRAGMENT.length);
  history.replaceState(history.state, '', location.pathname + location.search);
  return lineOfWord(word);
}

/**
 * Loads the page again with the fragment. A new fragment alone is no load, so it is set without one and the page reloaded.
 * @param {string} fragment
 */
function reloadTo(fragment) {
  history.replaceState(null, '', location.pathname + location.search + fragment);
  location.reload();
}

/** @param {EventTarget} target @param {string} type @param {EventListener} fn */
function listen(target, type, fn) {
  target.addEventListener(type, fn);
  waiting.push(() => target.removeEventListener(type, fn));
}

/**
 * Draws the lock, reads GET /api/lock and opens the session. Resolves once a session is started; never, while the
 * dashboard cannot open here.
 * @param {LockDeps} [deps]
 * @returns {Promise<void>}
 */
export function openLock(deps = {}) {
  const fetcher = deps.fetch ?? ((url, init) => pageFetch(url, /** @type {RequestInit | undefined} */ (init)));
  const credentials = deps.credentials ?? navigator.credentials;
  const root = deps.root ?? document.getElementById('app');
  const reload = deps.reload ?? reloadTo;
  const mine = ++gen;
  clearRenew();
  for (const off of waiting.splice(0)) off();
  /** @param {Node[]} nodes */
  const draw = (...nodes) => {
    if (mine === gen && root !== null) root.replaceChildren(...nodes);
  };
  const line = takeFragment();
  draw(lockScreen('locked', line));
  return new Promise((resolve) => {
    run({ fetcher, credentials, root, reload, mine, draw, line, resolve });
  });
}

/**
 * @param {{ fetcher: Fetcher, credentials: { get(o: object): Promise<any> }, root: HTMLElement | null, reload: (fragment: string) => void,
 *   mine: number, draw: (...nodes: Node[]) => void, line: string | null, resolve: () => void }} o
 */
function run(o) {
  const { fetcher, credentials, mine, draw, resolve } = o;
  /** A page loaded after a fall carries a reason: with the check off, it waits for a tap rather than opening at once. */
  const fromFall = o.line !== null;
  let line = o.line;
  /** What showing the page again, or coming online, tries again; null while there is nothing to try. @type {(() => void) | null} */
  let wake = null;
  const woken = () => {
    if (mine === gen && wake !== null && document.visibilityState === 'visible') wake();
  };
  listen(document, 'visibilitychange', woken);
  listen(window, 'online', woken);
  listen(window, 'pageshow', woken);

  /** Once a session is held: the lock's own listeners go, the fall's come, then the page goes on. */
  const opened = () => {
    clearRenew();
    wake = null;
    for (const off of waiting.splice(0)) off();
    fallOn(o.root, o.reload);
    resolve();
  };

  /** Whether a dismissed prepare may still read the lock again: once in a row, so two reads that disagree never loop. */
  let reread = true;
  /**
   * A prepare dismissed because the mode changed since the lock was read: the lock is read again, once in a row.
   * @returns {boolean} whether it was read again
   */
  const rereadOnce = () => {
    if (!reread || mine !== gen) return false;
    reread = false;
    clearRenew();
    wake = null;
    void readLock();
    return true;
  };

  let reading = false;
  /** Reads GET /api/lock; a read that fails shows W36, and the button, showing again or coming online read it again. */
  async function readLock() {
    if (reading || mine !== gen) return;
    reading = true;
    /** @type {any} */
    let body = null;
    let status = 0;
    try {
      const res = await fetcher('/api/lock', { credentials: 'same-origin', redirect: 'manual' });
      status = res.status;
      body = res.status === 200 ? await res.json() : null;
    } catch {
      body = null;
    }
    reading = false;
    if (mine !== gen) return;
    wake = null;
    if (status === 403) {
      draw(lockScreen('owner-only', LOCK_OWNER_ONLY));
      return;
    }
    if (!isPlain(body)) {
      wake = () => void readLock();
      draw(lockScreen('locked', W36, wake));
      return;
    }
    const rpId = typeof body.rpId === 'string' ? body.rpId : null;
    if (body.registration === true) {
      draw(lockScreen('register', null, () => draw(renderRegister(/** @type {any} */ ({ registration: true, me: { owner: true }, rpId }), null))));
      return;
    }
    if (body.answering === 'preview') {
      // Read-only, with no session: the lock's listeners go, the line is drawn once above the root, and the page goes on.
      clearRenew();
      for (const off of waiting.splice(0)) off();
      draw();
      drawPreviewLine(o.root);
      resolve();
      return;
    }
    if (body.answering !== 'on') {
      draw(lockScreen('cannot-open', LOCK_CANNOT_OPEN));
      return;
    }
    const mode = body.mode === 'off' ? 'off' : 'on';
    const answering = { mode, offOffered: body.offOffered === true, switchFrom: body.switchFrom ?? null, switchAt: body.switchAt ?? null, trustedKey: body.trustedKey ?? null };
    const state = { me: { owner: true }, rpId, answering, display: { project: { id: body.project } } };
    noteState(state);
    // Held answers are not kept waiting on the lock: the outbox sends them on its own open route now.
    void resendHeld();
    const post = makePost(fetcher);
    if (mode === 'off') void openOff(state, answering, post);
    else openOn(post);
  }

  /**
   * With the check off: a current device key opens it with no prompt, at once on a fresh load and on a tap after a fall.
   * No key of this window: W25 over the existing switch, which loads the page again into the lock once switched.
   * @param {object} state @param {{ offOffered: boolean, switchFrom: unknown, mode: string }} answering @param {import('./visit-key.js').Post} post
   */
  async function openOff(state, answering, post) {
    const key = await deviceKeyGet();
    if (mine !== gen) return;
    if (key === null || !keepDeviceKey(answering, { from: key.from }) || key.from !== answering.switchFrom) {
      history.replaceState(history.state, '', location.pathname + location.search + '#/switch');
      const screen = switchSlot.screens?.switch?.(/** @type {any} */ (state), [], /** @type {any} */ ({ refresh: () => o.reload('') }));
      draw(lockScreen('cannot-open', W25), ...(screen instanceof Node ? [screen] : []));
      return;
    }
    let busy = false;
    const startOff = async () => {
      if (busy || mine !== gen) return;
      busy = true;
      wake = null;
      draw(lockScreen('locked', line));
      /** @type {{ error?: string }} */
      let r;
      let prepared = false;
      try {
        const token = await VisitKey.prepare(post);
        prepared = !('error' in token);
        r = mine !== gen || 'error' in token ? { error: 'error' in token ? token.error : 'site' } : await VisitKey.start(token, credentials);
      } catch {
        // a network failure in the prepare or the start: W36, and the button tries again
        r = { error: 'site' };
      }
      busy = false;
      if (mine !== gen) return;
      if (prepared) reread = true;
      if (r.error === undefined) {
        opened();
        return;
      }
      if (!prepared && r.error === 'dismissed' && rereadOnce()) return;
      if (r.error !== 'dismissed') line = W36;
      wake = () => void startOff();
      draw(lockScreen('locked', line, wake));
    };
    if (fromFall) draw(lockScreen('locked', line, () => void startOff()));
    else await startOff();
  }

  /** With the check on: one prepared session held fresh, and one tap that asks for Face ID in the tap itself. @param {import('./visit-key.js').Post} post */
  function openOn(post) {
    /** The one prepared session, and when it was prepared. @type {{ token: object, at: number } | null} */
    let held = null;
    let busy = false;
    let preparing = false;
    const fresh = () => held !== null && Date.now() - held.at < RENEW_MS;

    /** The button: the tap while a fresh session is prepared, nothing while one is asked, else asking again. */
    const drawLocked = () => {
      const onOpen = busy || preparing ? undefined : fresh() ? tap : () => void prepare();
      draw(lockScreen('locked', line, onOpen));
    };

    /** The tap: the prompt is asked in the tap itself, nothing awaited before it. */
    function tap() {
      if (mine !== gen || busy || held === null) return;
      if (!fresh()) {
        // Gone stale (the phone slept through the renew): asked again quietly, and the next tap opens.
        held = null;
        void prepare();
        return;
      }
      const { token } = held;
      held = null;
      clearRenew();
      busy = true;
      const started = VisitKey.start(token, credentials);
      drawLocked();
      void started.then(
        (r) => r,
        () => ({ error: 'site' }),
      ).then((r) => {
        if (mine !== gen) return;
        busy = false;
        if (r.error === undefined) {
          opened();
          return;
        }
        if (r.error === 'dismissed') line = LOCK_NO_PASSKEY;
        else if (r.error !== 'stale') line = W36;
        void prepare();
      });
    }

    async function prepare() {
      if (mine !== gen || busy || preparing) return;
      clearRenew();
      preparing = true;
      held = null;
      drawLocked();
      /** @type {any} */
      let token;
      try {
        token = await VisitKey.prepare(post);
      } catch {
        token = { error: 'site' };
      }
      preparing = false;
      if (mine !== gen || busy) return;
      if (!isPlain(token) || 'error' in token) {
        if (isPlain(token) && token.error === 'dismissed' && rereadOnce()) return;
        if (!isPlain(token) || token.error !== 'dismissed') line = W36;
        drawLocked();
        return;
      }
      if (line === W36) line = o.line;
      reread = true;
      held = { token, at: Date.now() };
      renewTimer = setTimeout(() => {
        renewTimer = null;
        void prepare();
      }, RENEW_MS);
      drawLocked();
    }

    // Shown again or online: a session gone stale while asleep, or never prepared, is asked for again.
    wake = () => {
      if (!busy && !fresh()) void prepare();
    };
    void prepare();
  }

  wake = () => void readLock();
  void readLock();
}

/** The preview's one line, before the root; a second open finds it and draws none. @param {HTMLElement | null} root */
function drawPreviewLine(root) {
  if (root === null || root.parentNode === null) return;
  const before = root.previousElementSibling;
  if (before !== null && before.getAttribute('data-preview-line') === 'true') return;
  // A main element of its own: app.css's `main` rule gives it the page's width, side padding and top safe area. It is a note, not a second landmark.
  root.before(h('main', { role: 'note', 'data-preview-line': 'true' }, h('p', { class: 'tone-neutral' }, LOCK_PREVIEW)));
}

/** The announcer and the motion layer, both children of the body, can hold the dashboard's words: they are emptied. */
function clearScraps() {
  try {
    for (const el of document.querySelectorAll('body > .announcer, body > .motion-layer')) el.replaceChildren();
  } catch {
    // never throws
  }
}

/**
 * The lock in place of the root, at once. The root is replaced by an empty copy of itself, with no id, holding the lock:
 * a draw the router still has in flight goes to the old node, off the page, and a writer that finds the root by its id
 * finds none.
 * @param {HTMLElement | null} root @param {string | null} line
 * @returns {HTMLElement | null} the root now on the page
 */
function drawFallen(root, line) {
  clearScraps();
  if (root === null) return null;
  const lock = lockScreen('locked', line);
  if (!root.isConnected) {
    root.replaceChildren(lock);
    return root;
  }
  const fresh = /** @type {HTMLElement} */ (root.cloneNode(false));
  // Without the root's id, nothing that finds the page by it (the hold strip, the session head) draws onto the lock.
  fresh.removeAttribute('id');
  fresh.replaceChildren(lock);
  root.replaceWith(fresh);
  return fresh;
}

/**
 * The lock falls: a drop at pagehide draws the lock in place at once; a replaced session changes nothing; any other drop,
 * or a locked refusal from any call, draws the lock at once and loads the page again into it with its reason, once.
 * @param {HTMLElement | null} root @param {(fragment: string) => void} reload
 */
function fallOn(root, reload) {
  for (const off of subscribed.splice(0)) off();
  let fallen = false;
  /** @param {string} word */
  const fall = (word) => {
    if (fallen) return;
    fallen = true;
    root = drawFallen(root, lineOfWord(word));
    reload(FRAGMENT + word);
  };
  /** A page shown again from the back-forward cache after its pagehide is a new visit: it loads again into the lock. @param {Event} e */
  const shown = (e) => {
    if (/** @type {{ persisted?: unknown }} */ (e).persisted !== true || fallen) return;
    fallen = true;
    reload('');
  };
  subscribed.push(
    VisitKey.onDrop((reason) => {
      if (reason === 'pagehide') {
        root = drawFallen(root, null);
        window.addEventListener('pageshow', shown);
        subscribed.push(() => window.removeEventListener('pageshow', shown));
        return;
      }
      if (reason === 'replaced') return;
      fall(reason === 'switch' ? 'switched' : reason === 'until' ? 'expired' : 'ended');
    }),
    onLockedRefusal((reason) => fall(reason === 'expired' ? 'expired' : 'ended')),
  );
}
