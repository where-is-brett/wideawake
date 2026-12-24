// @ts-check
// The registration screen: a challenge held before the tap, create on the tap, the fingerprint with Copy after it.
// The key and the challenge live in memory only, for the page's life; nothing is stored.
import { backLink, h, nothingHere } from './h.js';
import { copyHelp, selectNode } from './copy-help.js';
import { pageFetch } from './page-fetch.js';
import { REG_PREPARED_MAX_MS, makePost, prepareRegistration, register } from './register.js';

/** @typedef {import('./register.js').Post} Post */
/** @typedef {import('./register.js').RegPrepared} RegPrepared */

export const REG_TITLE = 'Register your passkey';
export const REG_LINE = "This registers your passkey for this dashboard. Your phone will ask you to confirm it's you.";
export const REG_BUTTON = 'Register';
export const REG_DONE = "Registered. Your key's fingerprint:";
export const REG_COMPARE = 'If the installer on the Mac asks for the code your phone shows, type this one in by hand.';
export const REG_REFUSED = 'Not registered: the site refused it. Try again.';
export const REG_UNREACHABLE = "Not registered: couldn't reach the dashboard. Try again.";
export const REG_SIGNED_OUT = 'Not registered: the dashboard turned it away. Reload the page to sign in again.';
export const REG_NOT_READY = 'Registration could not start. Reload the page to try again.';

/** @type {{ post: Post, credentials: unknown } | null} */
let deps = null;
/** @type {Post | null} */
let defaultPost = null;
/** @type {RegPrepared | null} */
let prepared = null;
let asking = false;
let notReady = false;
let busy = false;
/** @type {string | null} */
let done = null;
/** @type {string | null} */
let line = null;
/** @type {HTMLElement | null} */
let section = null;
/** @type {HTMLButtonElement | null} */
let button = null;
/** @type {HTMLElement | null} */
let status = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let timer = null;
let listening = false;
/** True while the last draw was the screen, not the card. */
let on = false;
/** True once the done view is built: later draws keep its nodes. */
let doneBuilt = false;
/** Counts the resets, so an answer that comes after one is dropped. */
let epoch = 0;

/** @param {{ post: Post, credentials: unknown } | null} next */
export function useRegisterDeps(next) {
  deps = next;
}

/** Tests only: forget everything and clear the timer and the listener. */
export function resetRegisterState() {
  epoch++;
  clearTimer();
  if (listening) document.removeEventListener('visibilitychange', visibilityChanged);
  listening = false;
  on = false;
  doneBuilt = false;
  deps = null;
  defaultPost = null;
  prepared = null;
  asking = false;
  notReady = false;
  busy = false;
  done = null;
  line = null;
  section = null;
  button = null;
  status = null;
}

function clearTimer() {
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

/** @returns {Post} */
function postOf() {
  if (deps) return deps.post;
  if (!defaultPost) defaultPost = makePost((url, init) => pageFetch(url, init));
  return defaultPost;
}

/** The held challenge is dropped when it is no longer younger than the most it may be. */
function dropAged() {
  if (prepared && Date.now() - prepared.at >= REG_PREPARED_MAX_MS) {
    prepared = null;
    clearTimer();
  }
}

function ask() {
  if (asking || busy || notReady || done !== null || prepared) return;
  asking = true;
  const mine = epoch;
  void prepareRegistration(postOf()).then((got) => {
    if (mine !== epoch) return;
    asking = false;
    if ('error' in got) {
      notReady = true;
    } else {
      prepared = got;
      clearTimer();
      timer = setTimeout(renew, REG_PREPARED_MAX_MS);
    }
    draw();
  });
}

function renew() {
  timer = null;
  prepared = null;
  if (on && section && section.isConnected && document.visibilityState === 'visible') ask();
  draw();
}

function visibilityChanged() {
  if (document.visibilityState !== 'visible') return;
  dropAged();
  if (on && section && section.isConnected && !prepared) ask();
  draw();
}

function tapped() {
  if (busy || done !== null) return;
  dropAged();
  if (!prepared) {
    ask();
    draw();
    return;
  }
  const taken = prepared;
  prepared = null;
  clearTimer();
  busy = true;
  /** @type {Promise<any>} */
  let pending;
  try {
    pending = register(taken, /** @type {any} */ (deps ? deps.credentials : navigator.credentials), postOf());
  } catch {
    pending = Promise.resolve({ error: 'failed' });
  }
  const mine = epoch;
  void pending.then(
    (r) => r,
    () => ({ error: 'failed' }),
  ).then((r) => {
    if (mine !== epoch) return;
    busy = false;
    if (r && typeof r.fingerprint === 'string') {
      done = r.fingerprint;
      line = null;
      clearTimer();
    } else {
      const e = r && r.error;
      line = e === 'dismissed' ? null : e === 'unreachable' ? REG_UNREACHABLE : e === 'signed-out' ? REG_SIGNED_OUT : REG_REFUSED;
      ask();
    }
    draw();
  });
  draw();
}

/** Redraw the kept section in place. */
function draw() {
  if (!section || !button || !status) return;
  if (done !== null) {
    if (doneBuilt) return;
    doneBuilt = true;
    const fp = h('p', null, done);
    section.replaceChildren(
      backLink('#/', 'Home'),
      h('h2', null, REG_TITLE),
      h('p', null, REG_DONE),
      fp,
      copyHelp(null, () => /** @type {string} */ (done), () => selectNode(fp)),
      h('p', null, REG_COMPARE),
    );
    return;
  }
  button.disabled = busy || !prepared;
  status.textContent = notReady ? REG_NOT_READY : line;
  if (!section.contains(button)) section.replaceChildren(backLink('#/', 'Home'), h('h2', null, REG_TITLE), h('p', null, REG_LINE), button, status);
}

/**
 * @param {import('./model.js').State} state
 * @param {unknown} _actions
 * @returns {Node}
 */
export function renderRegister(state, _actions) {
  const me = state && state.me;
  if (!(state && state.registration === true && me && me.owner === true && typeof state.rpId === 'string')) {
    on = false;
    return nothingHere();
  }
  on = true;
  if (!listening) {
    document.addEventListener('visibilitychange', visibilityChanged);
    listening = true;
  }
  if (!section) {
    button = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', class: 'button' }, REG_BUTTON));
    button.addEventListener('click', tapped);
    status = h('p', { role: 'status' });
    section = h('section', { class: 'card', 'data-screen': 'register' });
  }
  dropAged();
  if (!prepared) ask();
  // A redraw by the router puts the section back in its parent with the same children; draw reconciles the rest.
  draw();
  return section;
}
