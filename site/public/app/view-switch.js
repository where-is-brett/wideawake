// @ts-check
// The switch's page module: the off starter, the words, the screen at #/switch, the prepared switch held
// before the tap, and the tap itself. Nothing here holds a key: the device key's private half stays in device-key.js.

import {
  ANSWER_ID_RE, ASSERTION_FAILS, CERT_TIME_RE, CHECK_OFF_COUNTS, PUBLIC_KEY_RE, SWITCH_PENDING_MS,
  base64urlEncode, challengeOfJson, switchJson,
} from './contract.js';
import { addCardLines, heldInMinute, useHeldCountChanged } from './answer.js';
import { deviceKeyGet } from './device-key.js';
import { h, nothingHere } from './h.js';
import { onAnsweringScreen } from './answering-screen.js';
import { switchOffered } from './model.js';
import { guardHeld, restartGuard, showFace, tapOk } from './view-confirm.js';
import { placeNoted } from './view-item.js';
import { GET_TIMEOUT_MS, useOffStart } from './visit-key.js';

/** @typedef {import('./model.js').State} State */
/** @typedef {import('./write.js').Actions} Actions */
/**
 * @typedef {{
 *   post: (path: string, body: object) => Promise<{ status: number, body: unknown }>,
 *   sha256: (bytes: Uint8Array) => Promise<Uint8Array>,
 *   credentials: { get(o: object): Promise<any> },
 *   visitKey: import('./view-confirm.js').VisitKeyLike,
 *   sendHeld: (reason: string) => Promise<unknown>,
 *   answeringChanged: () => void,
 *   card: { take: () => object | null, hold: () => void },
 *   deviceKeys: { make: typeof import('./device-key.js').deviceKeyMake, get: typeof import('./device-key.js').deviceKeyGet, remove: typeof import('./device-key.js').deviceKeyDelete },
 * }} SwitchDeps
 */
/** @typedef {'check' | 'used' | 'unavailable' | 'refused'} Why */
/** @typedef {{ at: number, switch: string, from: string, to: 'on' | 'off', challenge: Uint8Array, rpId: string, made: { publicKey: string, keep(from: string): Promise<boolean> } | null }} Prepared */
/** @typedef {{ at: number, refusal: Why }} Refusal */
/** @typedef {{ kind: 'w24', mode: 'on' | 'off', why: Why } | { kind: 'w25' | 'w28' | 'w29' }} Last */

/**
 * The off session's starter: signs the certificate with the kept device key, with no prompt.
 * `null` for no kept key, or when the key or its signing throws; it never rejects. A key found gone (another window
 * deleted it, or the read failed) is this window's no longer: the slot forgets it and tells the card, so the next draw
 * shows W25 with Confirm withheld (R34).
 * @param {string} cert
 * @returns {Promise<{ deviceKey: string, deviceSignature: string } | null>}
 */
export async function offStarter(cert) {
  try {
    const key = await deviceKeyGet();
    if (key === null) {
      record = null;
      if (headerCtx !== null) fillHeader(headerCtx.node, headerCtx.state);
      const d = deps;
      if (d !== null) {
        try {
          d.answeringChanged();
        } catch {
          // a redraw never breaks the start
        }
      }
      return null;
    }
    return { deviceKey: key.publicKey, deviceSignature: await key.sign(cert) };
  } catch {
    return null;
  }
}

useOffStart(offStarter);

// ---- the words: the page's own, the confirmation screen's with the one verb "switch" ----

const OFF_WARNING_START = `While it is off, the dashboard answers without asking for a Face ID check (your phone's unlock check: face, finger or passcode) in this window, and in any other window where you switch it off too. So anyone holding this phone unlocked can answer as you. Signing in elsewhere is not enough to answer. A new version of the dashboard deployed at your ask, anyone holding your Cloudflare account, or a session on the Mac that can change the dashboard itself, as the Cloudflare connector you left connected may allow, can answer from this window without asking you, until you retire your key. `;
const OFF_WARNING_END = ` Switching it off ends any answering open now. Switching it back on asks for a Face ID check.`;

export const SWITCH_OFF_TITLE = `Switch off the Face ID check?`;
export const SWITCH_OFF_WARNING = Object.freeze({
  notCounting: OFF_WARNING_START + `Answers given while it is off do not count until you decide, and are marked "Face ID check off".` + OFF_WARNING_END,
  counting: OFF_WARNING_START + `Answers given while it is off count as yours, and are marked "Face ID check off" in the record.` + OFF_WARNING_END,
});
export const SESSION_TITLE = `The Face ID check is off.`;
export const SESSION_WARNING = Object.freeze({
  notCounting: `Answers in this window ask for no Face ID check, are marked "Face ID check off", and do not count until you decide. A new version deployed at your ask can answer here too.`,
  counting: `Answers in this window ask for no Face ID check, and are marked "Face ID check off" in the record. A new version deployed at your ask can answer here too.`,
});
export const W25 = `The Face ID check is off, but this window holds no key for answering with it off: it was switched off in another window, or this window's stored data was cleared. To answer here, switch the Face ID check off here too, which asks for a Face ID check, or switch it on.`;
export const W28 = `The Face ID check is off. Answering in this window asks for no Face ID check until you switch it back on.`;
export const W29 = `The Face ID check is on. Each session asks for a Face ID check again. If another window still shows "The Face ID check is off", switch it on there too.`;
export const WHY = Object.freeze({
  check: `the Face ID check did not pass`,
  used: `that request was used or too old: try again`,
  unavailable: `answering is not available on the dashboard yet`,
  refused: `the site refused it: try again later`,
});

const OFF_BUTTON = `Switch the Face ID check off`;
const KEEP_ON = `Keep it on`;

/** W21: the switch's line and its button, for a mode. @param {'on' | 'off'} mode @returns {{ text: string, button: string }} */
export function w21(mode) {
  return mode === 'on' ? { text: `Face ID check: on`, button: `Switch off` } : { text: `Face ID check: off`, button: `Switch on` };
}

export const FACE_ID_ROW = `Face ID check`;
export const SWITCH_TITLE = `Face ID check`;
export const BACK_TO_SETTINGS = `Settings`;

/**
 * W22 in four paragraphs, whose words read in order and joined by one space are the form exactly.
 * @param {string} form @returns {string[]}
 */
export function w22Paragraphs(form) {
  const marks = [form.indexOf(`Signing in elsewhere`), form.indexOf(`Answers given while`), form.indexOf(`Switching it off ends`)];
  const cuts = [0, ...marks, form.length];
  const out = [];
  for (let i = 0; i + 1 < cuts.length; i++) out.push(form.slice(cuts[i], cuts[i + 1]).trim());
  return out;
}

/**
 * The Face ID row of Settings: On or Off by the mode, a link to the switch. Null unless the switch is offered.
 * @param {unknown} state @returns {Node | null}
 */
export function switchSettingsRow(state) {
  if (!switchOffered(state)) return null;
  const mode = modeOfState(/** @type {State} */ (state));
  return h(
    'a',
    { class: 'role-row', 'data-setting': 'face-id', href: '#/switch' },
    h('span', { class: 'row-label' }, FACE_ID_ROW),
    h('span', { class: 'row-value' }, mode === 'on' ? 'On' : 'Off'),
    h('span', { class: 'row-chev', 'aria-hidden': 'true' }, '›'),
  );
}

/** W24: a refused switch, with the mode it left and the reason. @param {'on' | 'off'} mode @param {Why} why @returns {string} */
export function w24(mode, why) {
  return `The Face ID check is still ${mode}. ${WHY[why]}`;
}

/** The form of a line whose text depends on whether answers given with the check off count. @param {{ notCounting: string, counting: string }} forms @returns {string} */
export function formOf(forms) {
  return CHECK_OFF_COUNTS ? forms.counting : forms.notCounting;
}

// ---- the page's one state ----

/** A prepared switch is renewed at this much below SWITCH_PENDING_MS and taken only while this much under it. */
export const SWITCH_MARGIN_MS = 60_000;
const RENEW_MS = SWITCH_PENDING_MS - 2 * SWITCH_MARGIN_MS;
const USABLE_MS = SWITCH_PENDING_MS - SWITCH_MARGIN_MS;
const BEGIN_PATH = '/api/answering/switch/begin';
const USE_PATH = '/api/answering/switch';

/** @type {SwitchDeps | null} */
let deps = null;
/** The screen drawn now: its state, its card, its head, its page node and the refresh it was given. @type {{ state: State, root: HTMLElement, head: HTMLElement, page: HTMLElement, refresh: (() => Promise<void>) | null } | null} */
let current = null;
/** The one prepared switch, or the refusal its ask met. @type {Prepared | Refusal | null} */
let held = null;
let preparing = false;
let busy = false;
let listening = false;
let epoch = 0;
/** @type {ReturnType<typeof setTimeout> | null} */
let renewTimer = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let expiryTimer = null;
/** @type {Last | null} */
let last = null;
/** Set once a switch off has kept its key in this visit: the session notice (W23) is not drawn again. */
let sessionNoticeDone = false;

/** @param {unknown} v @returns {v is Record<string, any>} */
const isPlain = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
/** @param {unknown} v @returns {v is Function} */
const isFn = (v) => typeof v === 'function';
/** @param {Prepared | Refusal | null} v @returns {v is Refusal} */
const isRefusal = (v) => v !== null && Object.hasOwn(v, 'refusal');

/** @param {unknown} d @returns {d is SwitchDeps} */
function plugOk(d) {
  if (!isPlain(d)) return false;
  const { credentials, visitKey, card, deviceKeys } = d;
  return (
    isFn(d.post) && isFn(d.sha256) && isFn(d.sendHeld) && isFn(d.answeringChanged) &&
    isPlain(credentials) && isFn(credentials.get) &&
    isPlain(visitKey) && isFn(visitKey.drop) &&
    isPlain(card) && isFn(card.take) && isFn(card.hold) &&
    isPlain(deviceKeys) && isFn(deviceKeys.make) && isFn(deviceKeys.get) && isFn(deviceKeys.remove)
  );
}

/** Keeps the plug when it is whole; anything else, and null, unplugs. @param {SwitchDeps | null} next */
export function plugSwitch(next) {
  if (plugOk(next)) {
    deps = next;
    if (!listening) {
      document.addEventListener('visibilitychange', visibilityChanged);
      window.addEventListener('pageshow', pageShown);
      listening = true;
    }
    return;
  }
  deps = null;
  clearAll();
  if (listening) {
    document.removeEventListener('visibilitychange', visibilityChanged);
    window.removeEventListener('pageshow', pageShown);
    listening = false;
  }
}

function clearTimers() {
  if (renewTimer !== null) clearTimeout(renewTimer);
  if (expiryTimer !== null) clearTimeout(expiryTimer);
  renewTimer = null;
  expiryTimer = null;
}

function clearAll() {
  epoch += 1;
  clearTimers();
  held = null;
  current = null;
  drawnMode = null;
  preparing = false;
  busy = false;
  last = null;
  sessionNoticeDone = false;
  record = undefined;
  reading = false;
  cardLinesAdded = false;
  lastState = null;
  ownerState = null;
  headerCtx = null;
  seen = null;
  w23Face = null;
}

/** Tests only: forgets the screen, the prepared switch, the last line and the timers; the plug stays. */
export function resetSwitchState() {
  clearAll();
}

function visibilityChanged() {
  if (document.visibilityState === 'visible' && current !== null) prepareSwitch(current.state);
}

// ---- the prepared switch ----

/** Whether what is held is a switch young enough to use. @returns {boolean} */
function heldUsable() {
  return held !== null && !isRefusal(held) && Date.now() - held.at < USABLE_MS;
}

/** Whether the button may be drawn enabled: a young switch whose `to` is the opposite of the mode drawn. @returns {boolean} */
function drawable() {
  return heldUsable() && held !== null && !isRefusal(held) && (current === null || held.to !== modeOfState(current.state));
}

/**
 * Asks for the one prepared switch when the plug is set, the owner's answering offers it, the hash is #/switch,
 * the page is visible, no ask is in flight, and nothing is held or what is held is old enough to renew.
 * A refused ask is not renewed until the screen opens again. Never throws.
 * @param {State} state
 */
export function prepareSwitch(state) {
  try {
    const d = deps;
    if (d === null || !switchOffered(state)) return;
    if (location.hash !== '#/switch') return;
    if (document.visibilityState !== 'visible') return;
    // A switch made for the other mode is nothing held: it is dropped, and one for this mode is asked.
    if (held !== null && !isRefusal(held) && held.to === modeOfState(state)) {
      held = null;
      clearTimers();
    }
    if (preparing) return;
    if (held !== null) {
      if (isRefusal(held)) return;
      const old = Date.now() - held.at;
      if (old < RENEW_MS) {
        if (renewTimer === null) armRenew(RENEW_MS - old);
        return;
      }
    }
    void ask(d, state);
  } catch {
    // never throws
  }
}

/** @param {number} ms */
function armRenew(ms) {
  if (renewTimer !== null) clearTimeout(renewTimer);
  renewTimer = setTimeout(() => {
    renewTimer = null;
    if (current !== null) prepareSwitch(current.state);
  }, ms);
}

/** @param {Why} why @param {number} at @returns {Refusal} */
const refusal = (why, at) => ({ at, refusal: why });

/**
 * One `switch/begin`, the challenge built over what the page made and the reply's three values.
 * @param {SwitchDeps} d @param {State} state @param {number} at @param {number} mine
 * @returns {Promise<Prepared | Refusal | null>} null when the page was reset meanwhile
 */
async function begin(d, state, at, mine) {
  const mode = modeOfState(state);
  const project = state.display?.project?.id;
  const site = state.rpId;
  if (typeof project !== 'string' || typeof site !== 'string') return refusal('refused', at);
  /** @type {Prepared['made']} */
  let made = null;
  /** @type {object} */
  let body = { to: 'on' };
  if (mode === 'on') {
    made = await d.deviceKeys.make();
    if (mine !== epoch) return null;
    if (made === null || !PUBLIC_KEY_RE.test(made.publicKey)) return refusal('refused', at);
    body = { to: 'off', deviceKey: made.publicKey };
  }
  const res = await d.post(BEGIN_PATH, body);
  if (mine !== epoch) return null;
  if (res.status !== 201) return refusal(res.status === 404 ? 'unavailable' : 'refused', at);
  const reply = res.body;
  if (!isPlain(reply)) return refusal('refused', at);
  const { switch: id, from, rpId } = reply;
  if (typeof id !== 'string' || !ANSWER_ID_RE.test(id) || typeof from !== 'string' || !CERT_TIME_RE.test(from) || rpId !== site) return refusal('refused', at);
  const to = mode === 'on' ? 'off' : 'on';
  const text = made === null ? switchJson({ switch: id, project, to: 'on', from }) : switchJson({ switch: id, project, to: 'off', deviceKey: made.publicKey, from });
  const challenge = await challengeOfJson(text, d.sha256);
  if (mine !== epoch) return null;
  return { at, switch: id, from, to, challenge, rpId: site, made };
}

/** @param {SwitchDeps} d @param {State} state */
async function ask(d, state) {
  preparing = true;
  const mine = epoch;
  const at = Date.now();
  /** @type {Prepared | Refusal | null} */
  let result;
  try {
    result = await begin(d, state, at, mine);
  } catch {
    result = mine === epoch ? refusal('refused', at) : null;
  }
  if (mine !== epoch || result === null) return;
  preparing = false;
  held = result;
  clearTimers();
  // A switch that lands for the mode now drawn would not change it: nothing is held, and one for this mode is asked.
  if (!isRefusal(result) && current !== null && result.to === modeOfState(current.state)) {
    held = null;
    prepareSwitch(current.state);
    draw();
    return;
  }
  if (!isRefusal(result)) {
    const old = Date.now() - result.at;
    armRenew(Math.max(0, RENEW_MS - old));
    expiryTimer = setTimeout(() => {
      expiryTimer = null;
      draw();
    }, Math.max(0, USABLE_MS - old));
  }
  draw();
}

/** Gives the prepared switch only while it is under SWITCH_PENDING_MS minus the margin, and empties the holder. @returns {object | null} */
export function takeSwitch() {
  if (!heldUsable() || held === null || isRefusal(held)) return null;
  const taken = held;
  held = null;
  clearTimers();
  return taken;
}

// ---- the screen ----

/** @param {State} state @returns {'on' | 'off'} */
const modeOfState = (state) => (state.answering?.mode === 'off' ? 'off' : 'on');

/** The line below the form: a refused ask's W24, else the last result. @param {State} state @returns {string | null} */
function lineText(state) {
  const mode = modeOfState(state);
  if (isRefusal(held)) return w24(mode, held.refusal);
  if (last === null) return null;
  if (last.kind === 'w24') return w24(last.mode, last.why);
  return last.kind === 'w25' ? W25 : last.kind === 'w28' ? W28 : W29;
}

/** Draws the screen into its own node; every face it draws is recorded for the tap guard. */
function draw() {
  const c = current;
  if (c === null) return;
  const { state, root, head } = c;
  const mode = modeOfState(state);
  drawnMode = mode;
  const usable = drawable();
  const enabled = usable && !busy;
  const line = lineText(state);
  while (root.firstChild) root.removeChild(root.firstChild);
  head.replaceChildren(
    ...(mode === 'on' ? [] : [h('a', { class: 'back role-text', href: '#/settings' }, BACK_TO_SETTINGS)]),
    h('h1', { class: 'list-title' }, SWITCH_TITLE),
  );
  const button = (/** @type {string} */ label, /** @type {string} */ role) => {
    const b = h('button', { type: 'button', class: role, disabled: !enabled }, label);
    b.addEventListener('click', () => {
      void switchTap();
    });
    return b;
  };
  const heldNow = heldInMinute();
  drawnHeld = heldNow;
  const heldLineText =
    heldNow === 0
      ? null
      : heldNow === 1
        ? '1 answer is still in its Undo minute. Switching sends it now.'
        : `${heldNow} answers are still in their Undo minute. Switching sends them now.`;
  if (mode === 'on') {
    root.appendChild(h('h2', null, SWITCH_OFF_TITLE));
    for (const text of w22Paragraphs(formOf(SWITCH_OFF_WARNING))) root.appendChild(h('p', { class: 'screen-line' }, text));
    if (heldLineText !== null) root.appendChild(h('p', { class: 'screen-line' }, heldLineText));
    root.appendChild(
      h(
        'div',
        { class: 'screen-actions stacked' },
        h('a', { class: 'role-primary keep-on', href: '#/settings' }, KEEP_ON),
        button(OFF_BUTTON, 'button role-text tone-trouble'),
      ),
    );
  } else {
    const face = w21('off');
    root.appendChild(h('p', { class: 'screen-line' }, face.text));
    if (heldLineText !== null) root.appendChild(h('p', { class: 'screen-line' }, heldLineText));
    root.appendChild(h('div', { class: 'screen-actions' }, button(face.button, 'button role-primary')));
  }
  if (line !== null) root.appendChild(h('p', { class: 'screen-line' }, line));
  // The held line is in the face: when it comes, goes or changes, the button moves, so the tap guard starts again.
  showFace([mode, enabled ? 'ready' : busy ? 'busy' : 'wait', line ?? '', heldLineText ?? ''].join('|'));
}

/** The count of answers in their Undo minute the screen last drew. */
let drawnHeld = 0;

// R5: the held line stays right while the screen is open: drawn again only when the count it shows has changed.
useHeldCountChanged(() => {
  const c = current;
  try {
    // Only while the principal is on the screen: the hash is the switch's.
    if (c === null || location.hash !== '#/switch' || heldInMinute() === drawnHeld) return;
    draw();
  } catch {
    // never throws
  }
});

/**
 * The switch screen. Nothing unless the owner's answering offers it and the plug is set. It keeps `actions.refresh`
 * for the tap's 204, and a refusal from before is forgotten when the screen opens again.
 * @param {State} state @param {Actions} actions @returns {Node}
 */
export function renderSwitch(state, actions) {
  if (deps === null || !switchOffered(state)) {
    current = null;
    return nothingHere();
  }
  const reopened = current === null || !current.root.isConnected;
  if (reopened && isRefusal(held)) held = null;
  const root = h('section', { class: 'card screen', 'data-screen': 'switch' });
  const head = h('header', { class: 'list-head' });
  const page = h('div', { class: 'list', 'data-screen': 'switch-page' }, head, root);
  current = { state, root, head, page, refresh: isPlain(actions) && isFn(actions.refresh) ? () => actions.refresh() : null };
  draw();
  if (reopened && modeOfState(state) === 'on') {
    queueMicrotask(() => {
      const keep = root.querySelector('.keep-on');
      if (keep !== null && keep.isConnected && keep instanceof HTMLElement) keep.focus();
    });
  }
  prepareSwitch(state);
  return page;
}

/** The mode the screen last drew, for Escape. @type {'on' | 'off' | null} */
let drawnMode = null;

/**
 * Escape on the switch-off screen goes back when the router has noted an earlier place in the app, else to Settings:
 * it never leaves the dashboard. @param {KeyboardEvent} e
 */
function escapePressed(e) {
  if (e.key !== 'Escape') return;
  const c = current;
  if (c === null || !c.page.isConnected || drawnMode !== 'on') return;
  if (placeNoted() && history.length > 1) history.back();
  else location.hash = '#/settings';
}
document.addEventListener('keydown', escapePressed);

// ---- the tap ----

/** @param {unknown} buf @returns {string | null} */
function b64Of(buf) {
  if (ArrayBuffer.isView(buf)) return base64urlEncode(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
  if (Object.prototype.toString.call(buf) === '[object ArrayBuffer]') return base64urlEncode(new Uint8Array(/** @type {ArrayBuffer} */ (buf)));
  return null;
}

/** The reason for W24 from the route's answer. @param {{ status: number, body: unknown }} res @returns {Why} */
function whyOf(res) {
  const word = isPlain(res.body) ? res.body.error : null;
  if (res.status === 422 && typeof word === 'string' && /** @type {readonly string[]} */ (ASSERTION_FAILS).includes(word)) return 'check';
  if (res.status === 409 && (word === 'used' || word === 'stale')) return 'used';
  if (res.status === 404) return 'unavailable';
  return 'refused';
}

/**
 * The tap, its synchronous part first: with the guard passed and a prepared switch in hand, the Face ID prompt is
 * asked before anything is awaited. Then the assertion is posted, and the page's state is changed or left as it was.
 * @returns {Promise<'done' | 'refused' | 'ignored'>}
 */
export function switchTap() {
  const d = deps;
  const c = current;
  if (d === null || c === null || busy || !tapOk()) return Promise.resolve('ignored');
  const prepared = /** @type {Prepared | null} */ (takeSwitch());
  // A switch made for the mode now drawn would not change it: no prompt.
  if (prepared === null || prepared.to === modeOfState(c.state)) return Promise.resolve('ignored');
  /** @type {Promise<any>} */
  let pending;
  try {
    pending = Promise.resolve(d.credentials.get({ publicKey: { challenge: prepared.challenge, rpId: prepared.rpId, userVerification: 'required', timeout: GET_TIMEOUT_MS } }));
  } catch (e) {
    pending = Promise.reject(e);
  }
  busy = true;
  draw();
  return finishTap(d, c, prepared, pending);
}

/** The tap is over without a switch: the screen is drawn again and a new switch is prepared. @param {State} state */
function tapOver(state) {
  busy = false;
  draw();
  prepareSwitch(state);
}

/**
 * @param {SwitchDeps} d @param {NonNullable<typeof current>} c @param {Prepared} prepared @param {Promise<any>} pending
 * @returns {Promise<'done' | 'refused'>}
 */
async function finishTap(d, c, prepared, pending) {
  const mine = epoch;
  const mode = modeOfState(c.state);
  /** @param {Why} why @returns {'refused'} */
  const refused = (why) => {
    last = { kind: 'w24', mode, why };
    tapOver((current ?? c).state);
    return 'refused';
  };
  /** @type {any} */
  let cred;
  try {
    cred = await pending;
  } catch {
    // the principal's own cancel, or a prompt that failed: no line
    if (mine !== epoch) return 'refused';
    tapOver((current ?? c).state);
    return 'refused';
  }
  if (mine !== epoch) return 'refused';
  const r = isPlain(cred) && isPlain(cred.response) ? cred.response : null;
  const authenticatorData = r === null ? null : b64Of(r.authenticatorData);
  const clientDataJSON = r === null ? null : b64Of(r.clientDataJSON);
  const signature = r === null ? null : b64Of(r.signature);
  if (authenticatorData === null || clientDataJSON === null || signature === null) return refused('refused');
  try {
    await d.sendHeld('switch');
  } catch {
    // what was held is the held store's to report
  }
  if (mine !== epoch) return 'refused';
  /** @type {{ status: number, body: unknown }} */
  let res;
  try {
    res = await d.post(USE_PATH, { switch: prepared.switch, authenticatorData, clientDataJSON, signature });
  } catch {
    if (mine !== epoch) return 'refused';
    return refused('refused');
  }
  if (mine !== epoch) return 'refused';
  if (res.status !== 204) return refused(whyOf(res));

  // The switch is made at the site, whatever happens to this page next.
  /** @type {Last['kind']} */
  let kind;
  if (prepared.to === 'off' && prepared.made !== null) {
    let kept = false;
    try {
      kept = (await prepared.made.keep(prepared.from)) === true;
    } catch {
      kept = false;
    }
    kind = kept ? 'w28' : 'w25';
    if (kept) {
      sessionNoticeDone = true;
      record = { from: prepared.from };
    }
  } else {
    try {
      await d.deviceKeys.remove();
    } catch {
      // a key that cannot be deleted is left; the site no longer trusts it
    }
    kind = 'w29';
  }
  try {
    d.visitKey.drop('switch');
  } catch {
    // a drop never breaks the screen
  }
  try {
    d.card.take();
    d.card.hold();
  } catch {
    // the card's holder is emptied when it can be
  }
  try {
    d.answeringChanged();
  } catch {
    // a redraw never breaks the screen
  }
  busy = false;
  last = { kind };
  draw();
  try {
    if (c.refresh !== null) void Promise.resolve(c.refresh()).catch(() => {});
  } catch {
    // a refresh that throws leaves the router's own line to say why
  }
  return 'done';
}

// ---- the slot: the device key's ending, the drop, the header and the card's line ----

/**
 * Whether this window keeps its device key on an owner state's `answering`, given the key's record (the `from` of the switch
 * that made it). Pure. A record that is `null`, or an `answering` that is not a plain object (no word on the mode), keeps it.
 * Otherwise it is kept only while the state reads as this window's own switch off, or older than it.
 * @param {unknown} answering @param {{ from: string } | null} record @returns {boolean}
 */
export function keepDeviceKey(answering, record) {
  if (record === null || !isPlain(answering)) return true;
  if (answering.offOffered !== true) return false;
  const { mode, switchFrom } = answering;
  if (mode !== 'on' && mode !== 'off') return false;
  if (switchFrom !== null && !(typeof switchFrom === 'string' && CERT_TIME_RE.test(switchFrom))) return false;
  if (mode === 'off' && switchFrom === record.from) return true;
  // A switch at or after this window's own, other than its own off: the key is no longer the site's.
  if (typeof switchFrom === 'string' && !(Date.parse(switchFrom) < Date.parse(record.from))) return false;
  return true;
}

/** The device key's record as this window knows it: `undefined` until it is read. @type {{ from: string } | null | undefined} */
let record;
let reading = false;
let cardLinesAdded = false;
/** The last state `switchBeforeDraw` was given, for the card's line. @type {State | null} */
let lastState = null;
/** The last owner state, for the key's rule once the record is read. @type {State | null} */
let ownerState = null;
/** The latest header node and the state it was drawn for, filled in place when the record arrives. @type {{ node: HTMLElement, state: State } | null} */
let headerCtx = null;
/** The session this page first saw current, and the switch time the state gave then. @type {{ session: string, switchFrom: unknown } | null} */
let seen = null;
/** The face of the W23 last drawn, for the tap guard; null while no W23 is drawn. @type {string | null} */
let w23Face = null;

/** Whether the record is this window's current device key for the state. @param {State} state @returns {boolean} */
function holdsCurrent(state) {
  const answering = state.answering;
  return record !== undefined && record !== null && keepDeviceKey(answering, record) && record.from === answering?.switchFrom;
}

/** A back-forward restore is a new visit: W23 is due again, and W28 is no longer on the screen. @param {Event} e */
function pageShown(e) {
  if (/** @type {{ persisted?: unknown }} */ (e).persisted !== true) return;
  sessionNoticeDone = false;
  if (last !== null && last.kind === 'w28') last = null;
}

/** W23: the notice of an off window that holds its key, until Continue. @param {HTMLElement} node @param {State} state @returns {HTMLElement} */
function w23(node, state) {
  const cont = h('button', { type: 'button', class: 'button role-secondary' }, 'Continue');
  cont.addEventListener('click', () => {
    // The page's 600 ms guard: W23 is filled in when the key's read lands, under a finger that may already be moving.
    if (!tapOk()) return;
    sessionNoticeDone = true;
    fillHeader(node, state);
  });
  return h(
    'div',
    { class: 'notice' },
    h('h2', { class: 'screen-question' }, SESSION_TITLE),
    h('p', null, formOf(SESSION_WARNING)),
    h('div', { class: 'screen-actions' }, cont, h('a', { class: 'plain-link role-text', href: '#/switch' }, `Switch the Face ID check on`)),
  );
}

/** Draws what the header shows for the state, in place. @param {HTMLElement} node @param {State} state */
function fillHeader(node, state) {
  const mode = modeOfState(state);
  /** @type {Node[]} */
  const parts = [];
  /** @type {string | null} */
  let notice = null;
  if (mode === 'off' && record !== undefined) {
    // On the answering screens the bar draws W25 through the gate, so the header leaves it out.
    if (!holdsCurrent(state)) {
      if (!onAnsweringScreen()) parts.push(h('div', { class: 'notice' }, h('p', null, W25)));
    } else if (!sessionNoticeDone) {
      parts.push(w23(node, state));
      notice = 'w23|' + formOf(SESSION_WARNING);
    }
  }
  // The guard's face is the card's too: it is recorded only on a draw that changes W23, as the card records its own.
  // Also when the guard holds no face (a view was dropped), so Continue is not dead.
  if (notice !== null && (notice !== w23Face || !guardHeld())) showFace(notice);
  // W23 newly drawn: a fresh 600 ms even when the guard already holds this face (a screen with no card view).
  if (notice !== null && notice !== w23Face) restartGuard();
  // W23 gone: what slid up under the principal's finger takes no second tap.
  if (notice === null && w23Face !== null) restartGuard();
  w23Face = notice;
  node.replaceChildren(...parts);
}

/**
 * The switch's header: no W21 (the Face ID row on Settings is the way to the switch), and while the mode is off W25 (this window holds no current key) or W23 (once a visit,
 * until Continue). Null unless the owner's answering offers the switch, and nothing at all while there is nothing to show.
 * It draws no W9: that is the session head's. @param {unknown} state @returns {Node | null}
 */
export function switchHeader(state) {
  if (!switchOffered(state)) {
    headerCtx = null;
    // W23 goes with the offer: what slides up takes no tap, and its face is forgotten so a return records a new one.
    if (w23Face !== null) {
      restartGuard();
      w23Face = null;
    }
    return null;
  }
  const s = /** @type {State} */ (state);
  const node = h('div', { class: 'switch-head' });
  headerCtx = { node, state: s };
  fillHeader(node, s);
  // With the mode off and the key not yet read, the node stays and is filled when the record arrives.
  if (node.childNodes.length === 0 && !(modeOfState(s) === 'off' && record === undefined)) return null;
  queueMicrotask(placeHeader);
  return node;
}

/**
 * After the router's draw: moves the current header into the open sheet, right after `.sheet-head`, and removes every other
 * switch header in the page, so a second draw racing this can never put a stale node back. With no sheet it stays where the
 * router put it. Never throws.
 */
function placeHeader() {
  try {
    const node = headerCtx === null ? null : headerCtx.node;
    if (node === null || !node.isConnected) return;
    const root = document.getElementById('app');
    if (root === null) return;
    const head = root.querySelector('article.sheet > .sheet-body > .sheet-head');
    if (head !== null) head.after(node);
    for (const other of root.querySelectorAll('.switch-head')) if (other !== node) other.remove();
  } catch {
    // never throws
  }
}

/**
 * W25 for the card, with Confirm withheld, while the last state's mode is off and this window holds no current key;
 * while the key is not yet read, no line (an empty fragment) and Confirm withheld.
 * @param {unknown} _item @returns {import('./view-confirm.js').CardLine | null}
 */
export function switchLineFor(_item) {
  try {
    const s = lastState;
    if (s === null || !switchOffered(s) || modeOfState(s) !== 'off') return null;
    // Until the device key's read lands: no line, and Confirm withheld (R28). A read that never lands keeps it so.
    if (record === undefined) return { line: document.createDocumentFragment(), confirm: false };
    if (holdsCurrent(s)) return null;
    return { line: h('p', { class: 'tone-trouble' }, W25), confirm: false };
  } catch {
    return null;
  }
}

/** Ends the device key when the owner's state says this window's switch off is over, as `keepDeviceKey` reads it. @param {SwitchDeps} d */
function applyKeyRule(d) {
  const s = ownerState;
  if (record === undefined || record === null || s === null) return;
  if (keepDeviceKey(s.answering, record)) return;
  // Only this window's own key: another window may since have kept a newer one in the shared record (R34).
  const from = record.from;
  record = null;
  void Promise.resolve()
    .then(() => d.deviceKeys.remove(from))
    .catch(() => {});
}

/** Reads the device key's record once, then applies the rule, fills the header and tells the card. @param {SwitchDeps} d */
function readRecord(d) {
  if (reading) return;
  reading = true;
  const mine = epoch;
  void Promise.resolve()
    .then(() => d.deviceKeys.get())
    .catch(() => null)
    .then((got) => {
      if (mine !== epoch) return;
      reading = false;
      record = isPlain(got) && typeof got.from === 'string' ? { from: got.from } : null;
      applyKeyRule(d);
      if (headerCtx !== null) fillHeader(headerCtx.node, headerCtx.state);
      // An off window's card line depends on the record: the card draws it again.
      if (lastState !== null && switchOffered(lastState) && modeOfState(lastState) === 'off') d.answeringChanged();
    });
}

/**
 * The switch's drop: a session key this page holds is dropped when the state reports another mode than the session's, or
 * another switch time than the one recorded when this page first saw that session current.
 * @param {SwitchDeps} d @param {State} state
 */
function dropCheck(d, state) {
  const cur = /** @type {any} */ (d.visitKey).current?.();
  if (!isPlain(cur) || typeof cur.session !== 'string') {
    seen = null;
    return;
  }
  const answering = state.answering;
  if (!isPlain(answering)) return;
  if (seen === null || seen.session !== cur.session) {
    seen = { session: cur.session, switchFrom: answering.switchFrom };
    if (answering.mode === cur.mode) return;
  } else if (answering.mode === cur.mode && answering.switchFrom === seen.switchFrom) {
    return;
  }
  seen = null;
  d.visitKey.drop('switch');
  setTimeout(d.answeringChanged, 0);
}

/**
 * Before any view is drawn: adds this slot's card-line source on the first call, as a gate source (read on its own, outside
 * the chain's order, so no order among the slots applies), drops a session key the state no longer fits, and ends the device key.
 * Each runs whatever the display is. Never throws. @param {unknown} state
 */
export function switchBeforeDraw(state) {
  try {
    if (!cardLinesAdded) {
      cardLinesAdded = true;
      addCardLines({ lineFor: switchLineFor, gate: true });
    }
    lastState = /** @type {State | null} */ (isPlain(state) ? state : null);
    const d = deps;
    if (d === null || lastState === null) return;
    ownerState = isPlain(lastState.me) && lastState.me.owner === true ? lastState : null;
    if (ownerState !== null) {
      try {
        dropCheck(d, ownerState);
      } catch {
        // a drop that fails leaves the session slot's own check
      }
    }
    if (record === undefined) readRecord(d);
    else applyKeyRule(d);
  } catch {
    // never throws
  }
}
