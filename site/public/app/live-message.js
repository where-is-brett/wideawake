// @ts-check
// The text each chat signature covers, and the checks of its values. Used by the
// Worker today, and written for the page and the Mac side too: plain JavaScript that imports only the contract beside it.

import { ANSWER_ID_RE, BARRED, REQUEST_SKEW_MS, SETTLES_MAX, hasBarred } from './contract.js';

/** The chat that is with the running session itself and about no item. */
export const RUNNING_CHAT = '~lead';
/** The most UTF-16 units of a message and of a card's words. */
export const SAY_MAX = 2000;
/** The most of a reply. */
export const LIVE_REPLY_MAX = 16_000;
/** The most of a card's reason. */
export const CARD_REASON_MAX = 500;
/** The most of one line of a card. */
export const CARD_LINE_MAX = 200;
/** The most message ids in one again, read, reply or stop. */
export const NAMES_MAX = 50;
/** A model's or an effort's name. */
export const CHOICE_RE = /^[a-z0-9][a-z0-9.-]{0,39}$/;
/** An item's id, and a project's: the display format's own rule. */
export const ITEM_ID_RE = /^[a-z0-9][a-z0-9._#-]{0,95}$/;
/** Why a reply was stopped. */
export const STOP_REASONS = Object.freeze(/** @type {const} */ (['stop', 'time', 'tries', 'check', 'old']));

/** @typedef {{ id: string, project: string, chat: string, text: string, model: string | null, effort: string | null, at: string }} Say */
/** @typedef {{ id: string, project: string, chat: string, messages: string[], at: string }} Again */
/** @typedef {{ id: string, project: string, chat: string, words: string, settles: string[], reason: string, replaces: null | { card: string } | { item: string }, at: string }} Card */

/**
 * The text a message's signature covers. Nothing is checked here: the caller has.
 * @param {string} session
 * @param {Say} say
 * @returns {string}
 */
export function sayMessage(session, say) {
  return JSON.stringify(['chat', 'say', session, say.id, say.project, say.chat, say.text, say.model, say.effort, say.at]);
}

/**
 * The text an ask-again's signature covers.
 * @param {string} session
 * @param {Again} again
 * @returns {string}
 */
export function againMessage(session, again) {
  return JSON.stringify(['chat', 'again', session, again.id, again.project, again.chat, again.messages, again.at]);
}

/**
 * The text a card's signature covers.
 * @param {string} session
 * @param {Card} card
 * @returns {string}
 */
export function cardMessage(session, card) {
  const r = card.replaces;
  const replaces = r === null ? null : 'card' in r ? ['card', r.card] : ['item', r.item];
  return JSON.stringify(['chat', 'card', session, card.id, card.project, card.chat, card.words, card.settles, card.reason, replaces, card.at]);
}

/**
 * Whether the value is an object with these keys and no other.
 * @param {unknown} value
 * @param {string[]} keys
 * @returns {value is Record<string, unknown>}
 */
function hasKeys(value, keys) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k));
}

/**
 * @param {unknown} value
 * @param {RegExp} re
 */
const matches = (value, re) => typeof value === 'string' && re.test(value);

/**
 * Whether the text is UTC with milliseconds and names a real time.
 * @param {unknown} at
 * @returns {at is string}
 */
export function isTime(at) {
  if (typeof at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(at)) return false;
  const ms = Date.parse(at);
  return !Number.isNaN(ms) && new Date(ms).toISOString() === at;
}

/**
 * The shape of what every signed chat value holds.
 * @param {Record<string, unknown>} v
 */
const headOk = (v) => matches(v.id, ANSWER_ID_RE) && matches(v.project, ITEM_ID_RE) && (v.chat === RUNNING_CHAT || matches(v.chat, ITEM_ID_RE)) && isTime(v.at);

/** @param {unknown} value */
const isChoice = (value) => value === null || matches(value, CHOICE_RE);

/**
 * @param {unknown} value
 * @param {unknown} own the id of the card that names it, which it may not replace
 */
function isReplaces(value, own) {
  if (value === null) return true;
  if (hasKeys(value, ['card'])) return value.card !== own && matches(value.card, ANSWER_ID_RE);
  return hasKeys(value, ['item']) && matches(value.item, ITEM_ID_RE);
}

/** The barred characters a text may hold wherever they stand: tab, line feed and carriage return. */
const BREAKS = ['\t', '\n', '\r'];
/** U+FE0F, which asks for an emoji's picture, and U+200D, which joins emoji into one. */
const PICTURE = String.fromCharCode(0xfe0f);
const JOINER = String.fromCharCode(0x200d);
/** U+2800, the braille pattern with no dots: not barred, not white space, and empty. */
const NO_DOTS = String.fromCharCode(0x2800);

/**
 * hasBarred's verdict for one code point, as one pattern made from the same ranges, with the lone surrogates: a text is
 * walked character by character, and the ranges asked one by one take too long for a reply.
 */
const BARRED_CHAR = new RegExp(`[${[...BARRED, [0xd800, 0xdfff]].map(([a, b]) => `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`).join('')}]`, 'u');

/**
 * Whether a person sees the character.
 * @param {string} ch one code point
 */
const visible = (ch) => ch.trim() !== '' && ch !== NO_DOTS && !BARRED_CHAR.test(ch);

/**
 * The one rule for a message, a reply, a card's words and a card's line: 1 to max UTF-16
 * units, at least one character a person can see, and nothing barred (a lone surrogate and
 * U+0000 among it) but tabs, line breaks, U+FE0F directly after a visible character, and
 * U+200D directly after a visible character or U+FE0F. So nothing unseen reorders the
 * text, and what can still stand unseen is U+FE0F and U+200D beside a visible character,
 * which no reader takes for words unless it decodes them on purpose.
 * @param {unknown} text
 * @param {number} max
 * @returns {'text' | null}
 */
export function textFault(text, max) {
  if (typeof text !== 'string' || text.length > max) return 'text';
  let seen = false;
  let before = '';
  for (const ch of text) {
    if (visible(ch)) seen = true;
    else if (ch === PICTURE) {
      if (!visible(before)) return 'text';
    } else if (ch === JOINER) {
      if (!visible(before) && before !== PICTURE) return 'text';
    } else if (BARRED_CHAR.test(ch) && !BREAKS.includes(ch)) return 'text';
    before = ch;
  }
  return seen ? null : 'text';
}

/**
 * The rule for a card's reason and lines, which are copied into an item: the rule for
 * texts, and nothing barred, so no line break.
 * @param {string} text
 * @param {number} max
 */
const lineFault = (text, max) => textFault(text, max) ?? (hasBarred(text) ? 'text' : null);

/**
 * @param {unknown} say
 * @returns {'shape' | 'text' | null}
 */
export function sayFault(say) {
  if (!hasKeys(say, ['id', 'project', 'chat', 'text', 'model', 'effort', 'at'])) return 'shape';
  if (!headOk(say) || typeof say.text !== 'string' || !isChoice(say.model) || !isChoice(say.effort)) return 'shape';
  return textFault(say.text, SAY_MAX);
}

/**
 * @param {unknown} again
 * @returns {'shape' | 'text' | null}
 */
export function againFault(again) {
  if (!hasKeys(again, ['id', 'project', 'chat', 'messages', 'at']) || !headOk(again)) return 'shape';
  const m = again.messages;
  if (!Array.isArray(m) || m.length < 1 || m.length > NAMES_MAX) return 'shape';
  // Array.from fills a hole with undefined, which `every` alone would pass over.
  return Array.from(m).every((id) => matches(id, ANSWER_ID_RE)) && new Set(m).size === m.length ? null : 'shape';
}

/**
 * @param {unknown} card
 * @returns {'shape' | 'text' | null}
 */
export function cardFault(card) {
  if (!hasKeys(card, ['id', 'project', 'chat', 'words', 'settles', 'reason', 'replaces', 'at']) || !headOk(card)) return 'shape';
  const { words, settles, reason } = card;
  if (typeof words !== 'string' || typeof reason !== 'string' || !isReplaces(card.replaces, card.id)) return 'shape';
  if (!Array.isArray(settles) || settles.length > SETTLES_MAX || !Array.from(settles).every((line) => typeof line === 'string')) return 'shape';
  return textFault(words, SAY_MAX) ?? lineFault(reason, CARD_REASON_MAX) ?? (settles.some((line) => lineFault(line, CARD_LINE_MAX)) ? 'text' : null);
}

/**
 * Whether a signed time counts: inside its session, not ahead of `now` and not too old, in
 * that order. The clock of a phone is given REQUEST_SKEW_MS. The session is that of a
 * certificate the caller has checked. What cannot be told is refused.
 * @param {unknown} at
 * @param {{ from: string, until: string }} session
 * @param {number} now in milliseconds
 * @param {number} maxAgeMs
 * @returns {'session' | 'ahead' | 'old' | null}
 */
export function timeFault(at, session, now, maxAgeMs) {
  if (!isTime(at)) return 'session';
  const t = Date.parse(at);
  // Each test asks for what must be true, so a NaN on either side refuses.
  if (!(t >= Date.parse(session.from) - REQUEST_SKEW_MS && t <= Date.parse(session.until) + REQUEST_SKEW_MS)) return 'session';
  if (!(t <= now + REQUEST_SKEW_MS)) return 'ahead';
  return t >= now - maxAgeMs ? null : 'old';
}
