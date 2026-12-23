// @ts-check
// The look of the heavy decisions: the card, Home's Decisions section, and the Heavy section of Your answers.
// Text goes in as text, through h() only. Nothing here reads an item's params (it is handed on to approve) or an
// action's name.

import { h, nothingHere } from './h.js';
import { TAP_GUARD_MS, dateText, shortTime, switchOffered } from './model.js';
import { approveHeavy, heavyGroups, withdrawHeavy } from './heavy.js';
import { W13, heldLine, useHeavyMoved } from './view-held.js';
import { makePost, pageSha256 } from './visit-key.js';
import { pageFetch } from './page-fetch.js';

/** @typedef {import('./model.js').State} State */

export const DECISIONS_TITLE = 'Decisions';
export const HEAVY_TITLE = 'Heavy';
export const DECIDED = 'Decided';
export const APPROVE_LABEL = 'Approve with Face ID';
export const OFF_LINE = 'Face ID is off for answers; decisions need it on.';
export const CANCELLED = 'Face ID was cancelled. Nothing was approved.';
export const CLOCK_OFF = "This phone's clock is more than 5 minutes off. Nothing was approved.";
export const CHANGED = 'This decision changed. Showing it again.';
export const NOT_APPROVED = 'Not approved. Try again.';
export const NOT_UNDONE = 'Not undone. Try again.';
export const RECORD_WORDS = Object.freeze({ approved: 'Approved', withdrawn: 'Withdrawn', replaced: 'Replaced', delivered: 'Reached the Mac', expired: 'Expired' });

/** The hold before an approval is handed on, in milliseconds. */
const HOLD_MS = 60_000;
const STATES = ['approved', 'withdrawn', 'delivered', 'expired'];

/** @type {any} */
let callMemo = null;

/**
 * The calls the card makes. Tests replace members. `call` is built on first read, so a missing credentials store never
 * throws at import.
 */
export const heavyDeps = {
  approve: approveHeavy,
  withdraw: withdrawHeavy,
  get call() {
    if (callMemo === null) {
      callMemo = { post: makePost(pageFetch), sha256: pageSha256, credentials: navigator.credentials, now: () => Date.now() };
    }
    return callMemo;
  },
  set call(v) {
    callMemo = v;
  },
  now: () => Date.now(),
  refresh: () => {},
  redraw: () => {},
};

/** The held approvals of this page load, by group: the record id and when the hold ends. @type {Map<string, { id: string, until: number }>} */
let heldMem = new Map();
/** Groups this load knows are decided. @type {Set<string>} */
let decidedMem = new Set();
/** Records this load took back. @type {Set<string>} */
let undoneMem = new Set();
/** Groups whose approval is in flight, so a card drawn meanwhile is locked. @type {Set<string>} */
let flightMem = new Set();
/** Groups whose withdraw is in flight. @type {Set<string>} */
let undoMem = new Set();
/** The line kept for a group's next card, until an option is chosen or an approval succeeds. @type {Map<string, string>} */
let noteMem = new Map();

/** Tests only: forgets the held approvals kept in memory. @returns {void} */
export function resetHeavy() {
  heldMem = new Map();
  decidedMem = new Set();
  undoneMem = new Set();
  flightMem = new Set();
  undoMem = new Set();
  noteMem = new Map();
}

/** @param {unknown} v @returns {v is Record<string, any>} */
const isPlain = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
/** @param {unknown} v @returns {boolean} */
const lines = (v) => Array.isArray(v) && v.every((l) => typeof l === 'string');

/** The heavy block when it is a plain object, else null. @param {State} state @returns {Record<string, any> | null} */
function blockOf(state) {
  const b = isPlain(state) ? /** @type {any} */ (state).heavy : undefined;
  return isPlain(b) ? b : null;
}

/** The live, well-shaped items. @param {Record<string, any>} block @returns {any[]} */
function liveItems(block) {
  const list = Array.isArray(block.items) ? block.items : [];
  return list.filter(
    (it) =>
      isPlain(it) && it.goneAt === null && typeof it.key === 'string' && typeof it.project === 'string' && typeof it.action === 'string' &&
      typeof it.group === 'string' && typeof it.title === 'string' && isPlain(it.params) && lines(it.text),
  );
}

/** The well-shaped records. @param {Record<string, any>} block @returns {any[]} */
function validRecords(block) {
  const list = Array.isArray(block.records) ? block.records : [];
  return list.filter(
    (r) =>
      isPlain(r) && typeof r.id === 'string' && typeof r.group === 'string' && typeof r.title === 'string' && lines(r.text) &&
      STATES.includes(r.state) && typeof r.approvedAt === 'string' && Number.isFinite(Date.parse(r.approvedAt)),
  );
}

/** @param {any[]} records @param {string} group @param {number} now @returns {boolean} */
function decidedBy(records, group, now) {
  if (decidedMem.has(group)) return true;
  const mem = heldMem.get(group);
  if (mem !== undefined && mem.until <= now) return true;
  return records.some((r) => r.group === group && (r.state === 'delivered' || (r.state === 'approved' && !undoneMem.has(r.id) && Date.parse(r.approvedAt) + HOLD_MS <= now)));
}

/** The approval of this group still inside its hold, or null. @param {any[]} records @param {string} group @param {number} now @returns {{ id: string, until: number } | null} */
function heldOf(records, group, now) {
  const mem = heldMem.get(group);
  if (mem !== undefined && mem.until > now) return mem;
  /** @type {{ id: string, until: number } | null} */
  let best = null;
  for (const r of records) {
    if (r.group !== group || r.state !== 'approved' || typeof r.id !== 'string' || undoneMem.has(r.id)) continue;
    const until = Date.parse(r.approvedAt) + HOLD_MS;
    if (until > now && (best === null || until > best.until)) best = { id: r.id, until };
  }
  return best;
}

/** @param {string} text @returns {HTMLElement} */
const para = (text) => h('p', null, text);

/**
 * The card of one group.
 * @param {State} state @param {string | null} groupKey @param {Date} _now
 * @returns {Node}
 */
export function renderHeavyCard(state, groupKey, _now) {
  const block = blockOf(state);
  if (block === null || typeof groupKey !== 'string') return nothingHere();
  const items = liveItems(block);
  const group = heavyGroups(items).find((g) => g.groupKey === groupKey);
  if (group === undefined) return nothingHere();
  const records = validRecords(block);
  const answering = /** @type {any} */ (state).answering;
  const checkOff = switchOffered(state) && isPlain(answering) && answering.mode === 'off';

  const card = h('section', { class: 'card', 'data-screen': 'heavy' });
  /** @type {number | null} */
  let chosen = null;
  let changedAt = Date.now();
  // Something outside the card moved its button: the guard starts again.
  useHeavyMoved(() => {
    changedAt = Date.now();
  });
  const inFlight = () => flightMem.has(groupKey);
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null;
  /** @type {{ setSeconds(n: number): void } | null} */
  let line = null;
  let heldNow = /** @type {{ id: string, until: number } | null} */ (null);

  const stopTimer = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  const secondsLeft = () => Math.max(1, Math.ceil((/** @type {{ until: number }} */ (heldNow).until - heavyDeps.now()) / 1000));

  /** @param {string} text */
  const say = (text) => {
    noteMem.set(groupKey, text);
  };

  const paint = () => {
    stopTimer();
    line = null;
    const now = heavyDeps.now();
    const decided = decidedBy(records, groupKey, now);
    heldNow = decided ? null : heldOf(records, groupKey, now);
    const locked = decided || checkOff || heldNow !== null || inFlight();
    if (decided) noteMem.delete(groupKey);
    const message = noteMem.get(groupKey) ?? null;
    const radios = group.options.map((o, i) => {
      const b = h(
        'button',
        { type: 'button', class: 'option other', role: 'radio', 'aria-checked': chosen === i ? 'true' : 'false', disabled: locked },
        ...(o.words.length > 0 ? o.words : [items.find((it) => it.key === o.key)?.title ?? '']).map((w) => h('span', { class: 'option-text' }, w)),
      );
      b.addEventListener('click', () => {
        if (locked || inFlight()) return;
        chosen = i;
        changedAt = Date.now();
        noteMem.delete(groupKey);
        paint();
      });
      return b;
    });
    const at = chosen;
    const picked = at === null ? null : items.find((it) => it.key === group.options[at].key) ?? null;
    /** @type {Node[]} */
    const tail = [];
    if (message !== null) tail.push(h('p', { role: 'status' }, message));
    if (picked !== null && !decided && !checkOff) tail.push(h('div', { class: 'heavy-drawn' }, ...picked.text.map(para)));
    if (decided) tail.push(para(DECIDED));
    else if (heldNow !== null) {
      const held = heldNow;
      const hl = heldLine(secondsLeft(), () => void undo(held.id), true);
      line = hl;
      if (undoMem.has(groupKey)) hl.node.querySelector('button.held-undo')?.setAttribute('disabled', '');
      tail.push(hl.node);
      timer = setInterval(() => {
        if (!card.isConnected) return stopTimer();
        if (heldNow !== null && heldNow.until - heavyDeps.now() <= 0) return paint();
        line?.setSeconds(secondsLeft());
      }, 1000);
    } else if (checkOff) tail.push(para(OFF_LINE));
    else {
      const button = h('button', { type: 'button', class: 'button', disabled: picked === null || inFlight() }, APPROVE_LABEL);
      button.addEventListener('click', () => void tap(button));
      tail.push(button);
    }
    card.replaceChildren(
      h('h2', null, group.title),
      ...group.question.map(para),
      h('div', { role: 'radiogroup' }, ...radios),
      ...tail,
    );
  };

  /** @param {HTMLElement} button */
  const tap = async (button) => {
    if (inFlight() || chosen === null) return;
    if (Date.now() - changedAt < TAP_GUARD_MS) return;
    const picked = items.find((it) => it.key === group.options[/** @type {number} */ (chosen)].key);
    if (picked === undefined) return;
    const drawn = [...card.querySelectorAll('.heavy-drawn p')].map((p) => p.textContent ?? '');
    flightMem.add(groupKey);
    button.setAttribute('disabled', '');
    /** @type {any} */
    let res;
    try {
      res = await heavyDeps.approve(
        { key: picked.key, project: picked.project, action: picked.action, group: picked.group, params: picked.params, title: picked.title, text: picked.text },
        drawn,
        heavyDeps.call,
      );
    } catch {
      res = { ok: false, reason: 'site' };
    }
    flightMem.delete(groupKey);
    if (isPlain(res) && res.ok === true && typeof res.id === 'string') {
      const until = Date.parse(res.holdUntil);
      heldMem.set(groupKey, { id: res.id, until: Number.isFinite(until) ? until : heavyDeps.now() + HOLD_MS });
      noteMem.delete(groupKey);
    } else {
      // The line moves the button: the guard starts again.
      changedAt = Date.now();
      const reason = isPlain(res) ? res.reason : null;
      if (reason === 'cancelled') say(CANCELLED);
      else if (reason === 'clock') say(CLOCK_OFF);
      else if (reason === 'changed') {
        say(CHANGED);
        try {
          heavyDeps.refresh();
        } catch {
          // never throws
        }
      } else if (reason === 'decided') decidedMem.add(groupKey);
      else say(NOT_APPROVED);
    }
    // The card the tap came from may have been replaced while the sheet was open: the visible one is drawn again.
    if (card.isConnected) paint();
    else {
      try {
        heavyDeps.redraw();
      } catch {
        // never throws
      }
    }
  };

  /** @param {string} id */
  const undo = async (id) => {
    if (undoMem.has(groupKey)) return;
    undoMem.add(groupKey);
    card.querySelector('button.held-undo')?.setAttribute('disabled', '');
    /** @type {any} */
    let res;
    try {
      res = await heavyDeps.withdraw(id, heavyDeps.call);
    } catch {
      res = { ok: false, reason: 'site' };
    }
    undoMem.delete(groupKey);
    if (isPlain(res) && res.ok === true) {
      heldMem.delete(groupKey);
      undoneMem.add(id);
      say(W13);
      changedAt = Date.now();
    } else if (isPlain(res) && res.reason === 'late') decidedMem.add(groupKey);
    else say(NOT_UNDONE);
    if (card.isConnected) paint();
    else {
      try {
        heavyDeps.redraw();
      } catch {
        // never throws
      }
    }
  };

  paint();
  return card;
}

/** Home's Decisions section, or null. @param {State} state @returns {Node | null} */
export function heavyHomeSection(state) {
  const block = blockOf(state);
  if (block === null) return null;
  const groups = heavyGroups(liveItems(block));
  if (groups.length === 0) return null;
  const records = validRecords(block);
  const now = heavyDeps.now();
  return h(
    'section',
    null,
    h('h2', { class: 'section-title' }, DECISIONS_TITLE),
    ...groups.map((g) => {
      const note = decidedBy(records, g.groupKey, now) ? DECIDED : (g.question[0] ?? null);
      return h(
        'a',
        { class: 'card entry', href: '#/heavy/' + encodeURIComponent(g.groupKey) },
        h('span', { class: 'entry-label' }, g.title),
        note ? h('span', { class: 'entry-note' }, note) : null,
      );
    }),
  );
}

/** @param {any} r @returns {{ word: string, at: string | null }} */
function wordOf(r) {
  if (r.state === 'delivered') return { word: RECORD_WORDS.delivered, at: typeof r.deliveredAt === 'string' ? r.deliveredAt : null };
  if (r.state === 'expired') return { word: RECORD_WORDS.expired, at: null };
  if (r.state === 'withdrawn') {
    return { word: r.withdrawnBy === 'replaced' ? RECORD_WORDS.replaced : RECORD_WORDS.withdrawn, at: typeof r.withdrawnAt === 'string' ? r.withdrawnAt : null };
  }
  return { word: RECORD_WORDS.approved, at: null };
}

/** Your answers' Heavy section, or null. @param {State} state @param {Date} now @returns {Node | null} */
export function heavyAnswersSection(state, now) {
  const block = blockOf(state);
  if (block === null) return null;
  const records = validRecords(block)
    .map((r, i) => ({ r, i, t: Date.parse(r.approvedAt) }))
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .map((x) => x.r);
  if (records.length === 0) return null;
  return h(
    'section',
    null,
    h('h2', { class: 'section-title' }, HEAVY_TITLE),
    ...records.map((r) => {
      const { word, at } = wordOf(r);
      const when = at === null || !Number.isFinite(Date.parse(at)) ? '' : ` · ${shortTime(at, now)}`;
      return h(
        'div',
        { class: 'card answer-entry' },
        h('h3', { class: 'answer-q' }, r.title),
        ...r.text.map(para),
        h('p', { class: 'answer-meta' }, `Approved ${dateText(new Date(r.approvedAt))}`),
        h('p', { class: 'answer-status tone-neutral' }, word + when),
      );
    }),
  );
}
