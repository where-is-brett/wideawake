// @ts-check
// The shapes of the spool's answers and sessions, the six marks and the four Answer forms.
// Every field is read once, from an own data property; an accessor is refused and never called.
// Nothing here throws out: a value of the wrong shape gives null or false.
import { bytesOk, certificateFault, certificateOf, cryptoCopy, plainCopy } from './certificate.js';
import { ANSWER_ID_RE, ANSWER_KINDS, CHECK_OFF_COUNTS, CHOICES, COMMIT40_RE, HEX64_RE, RAW_SIGNATURE_RE, answerHash, answerMessage, answerable, checkFieldsV2, hasBarred, isChoiceText, kindOf, rev, sessionDaysOk, verifyRawSignature } from './contract.js';

/** @typedef {{ id: string, session: string, item: string, kind: 'tap' | 'confirmed' | 'tap-off' | 'confirmed-off', choice: 'proposed' | 'option', text: string, day: string, rev: string, builtFrom: string, signature: string }} SpoolAnswer */
/** @typedef {{ id: string, mode: 'on' | 'off', key: string, publicKey: string, from: string, until: string, authenticatorData: string, clientDataJSON: string, signature: string, deviceKey: string | null, deviceSignature: string | null, switch: string | null, switchFrom: string | null }} SpoolSession */
/** @typedef {{ name: 'session' | 'session-off', session: SpoolSession } | { name: 'answer', answer: SpoolAnswer, ref: string }} ParsedMark */

const LIB_ANSWER_KEYS = ['id', 'session', 'item', 'kind', 'choice', 'text', 'day', 'rev', 'builtFrom', 'signature'];
const LIB_TEXT_MAX = 8000;
/** The longest JSON string a text can make: every unit escaped as six characters, with the two quotes. */
const LIB_JSON_MAX = LIB_TEXT_MAX * 6 + 2;
/** The longest Answer line: the text's JSON string, and the form, the day and the id around it. */
const LIB_LINE_MAX = LIB_JSON_MAX + 200;
/** The longest session line: its bounded fields. */
const LIB_SESSION_LINE_MAX = 8000;
const LIB_TAIL_LEN = 260;
/** The longest reference an answer may carry into a mark; a longer item gives no mark. */
const LIB_REF_MAX = 50000;
/** The longest answer mark: the longest name, the reference, the choice, the JSON text and the fixed tail. */
const LIB_ANSWER_LINE_MAX = 'Answer-confirmed-off: '.length + LIB_REF_MAX + ': proposed '.length + LIB_JSON_MAX + LIB_TAIL_LEN;
/** The longest line the formers can make, which a block's line may not exceed before it is scanned. */
const LIB_BLOCK_LINE_MAX = Math.max(LIB_ANSWER_LINE_MAX, LIB_SESSION_LINE_MAX);
const LIB_LINE_TAIL_LEN = 40;

/** @param {number} y */
function libLeap(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/**
 * Whether a value is a string `YYYY-MM-DD` that names a real calendar day.
 * @param {unknown} s
 * @returns {s is string}
 */
function libRealDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(5, 7));
  const d = Number(s.slice(8, 10));
  if (m < 1 || m > 12 || d < 1) return false;
  const last = m === 2 ? (libLeap(y) ? 29 : 28) : m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
  return d <= last;
}

/** @param {unknown} v @param {readonly string[]} list */
function libOneOf(v, list) {
  if (typeof v !== 'string') return false;
  for (const x of list) if (x === v) return true;
  return false;
}

const LIB_ENTRY_KEYS = ['item', 'fields'];
const LIB_DAYS_KEYS = ['built', 'next', 'landing'];
const LIB_FIELD_KEYS = ['name', 'text'];
const LIB_PLACED_KEYS = ['item', 'fields', 'place'];

/**
 * A copy of an entry's field list, or null: a true array with every place from 0 to its length an own
 * enumerable data property, and no other own property.
 * @param {unknown} a
 * @returns {unknown[] | null}
 */
function libTrueList(a) {
  if (!Array.isArray(a) || Object.getPrototypeOf(a) !== Array.prototype) return null;
  const length = Object.getOwnPropertyDescriptor(a, 'length');
  if (length === undefined || !('value' in length)) return null;
  const n = length.value;
  // The places and `length`: the count is checked first, so the loop never runs past what is there.
  if (Reflect.ownKeys(a).length !== n + 1) return null;
  /** @type {unknown[]} */
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = Object.getOwnPropertyDescriptor(a, String(i));
    if (d === undefined || !('value' in d) || d.enumerable !== true) return null;
    out.push(d.value);
  }
  return out;
}

/**
 * A copy of an entry, or null: an ordinary object with exactly `item`, a string, and `fields`, a list
 * of ordinary objects with exactly the strings `name` and `text`, which together are a full version-2
 * list. Each is read once, from an own data property, before anything looks at it; an accessor is
 * refused and never called, and nothing is turned into a string.
 *
 * An entry may also hold `place`, a string that says where the question sits. It is not signed and
 * the checks never look at it; whoever calls compares it. The copy holds `item` and `fields` only.
 * @param {unknown} e
 * @returns {Entry | null}
 */
function libEntryOf(e) {
  try {
    const v = plainCopy(e, LIB_ENTRY_KEYS) ?? plainCopy(e, LIB_PLACED_KEYS);
    if (v === null || typeof v.item !== 'string') return null;
    if (Object.hasOwn(v, 'place') && typeof v.place !== 'string') return null;
    const list = libTrueList(v.fields);
    if (list === null) return null;
    /** @type {{ name: string, text: string }[]} */
    const fields = [];
    for (const one of list) {
      const f = plainCopy(one, LIB_FIELD_KEYS);
      if (f === null || typeof f.name !== 'string' || typeof f.text !== 'string') return null;
      fields.push({ name: f.name, text: f.text });
    }
    if (checkFieldsV2(fields) !== null) return null;
    return { item: v.item, fields };
  } catch {
    return null;
  }
}

/**
 * The real day `n` days from a real day, by calendar arithmetic on its parts, or null when the
 * result leaves the years 0000 to 9999 (where a text no longer compares as a day).
 * @param {string} day
 * @param {number} n
 * @returns {string | null}
 */
function libAddDays(day, n) {
  const d = new Date(0);
  d.setUTCFullYear(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)) + n);
  const y = d.getUTCFullYear();
  if (!(y >= 0 && y <= 9999)) return null;
  return `${String(y).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

/**
 * The checked copy of a spool answer, or null.
 * @param {unknown} a
 * @returns {SpoolAnswer | null}
 */
function libAnswerOf(a) {
  const v = plainCopy(a, LIB_ANSWER_KEYS);
  if (v === null) return null;
  const { id, session, item, kind, choice, text, day, rev, builtFrom, signature } = v;
  if (typeof id !== 'string' || !ANSWER_ID_RE.test(id)) return null;
  if (typeof session !== 'string' || !ANSWER_ID_RE.test(session)) return null;
  if (typeof item !== 'string' || libRefOf(item) === null) return null;
  if (!libOneOf(kind, ANSWER_KINDS) || !libOneOf(choice, CHOICES)) return null;
  if (typeof text !== 'string' || text.length > LIB_TEXT_MAX) return null;
  if (!libRealDay(day)) return null;
  if (typeof rev !== 'string' || !HEX64_RE.test(rev)) return null;
  if (typeof builtFrom !== 'string' || !COMMIT40_RE.test(builtFrom)) return null;
  if (!bytesOk(signature, RAW_SIGNATURE_RE, 64)) return null;
  return /** @type {SpoolAnswer} */ ({ id, session, item, kind, choice, text, day, rev, builtFrom, signature });
}

/**
 * Whether a value is a spool answer: an ordinary object with exactly the ten keys, each an own
 * data property of its shape. A text of length 0 passes here; check 8 refuses it.
 * @param {unknown} a
 * @returns {a is SpoolAnswer}
 */
export function spoolAnswerOk(a) {
  return libAnswerOf(a) !== null;
}

/**
 * Whether a value is a spool session: an ordinary object with exactly the thirteen keys, each an
 * own data property of its shape, the off fields present exactly when the mode is off.
 * @param {unknown} s
 * @returns {s is SpoolSession}
 */
export function spoolSessionOk(s) {
  return certificateOf(s) !== null;
}

/** The six names a landing's lines may start with (before the colon), frozen. */
export const MARK_NAMES = Object.freeze(['Answer-session', 'Answer-session-off', 'Answer-tap', 'Answer-confirmed', 'Answer-tap-off', 'Answer-confirmed-off']);

/**
 * The line of a checked session.
 * @param {SpoolSession} s
 * @returns {string}
 */
function libSessionLine(s) {
  if (s.mode === 'on') {
    return `Answer-session: ${s.id} ${s.key} ${s.from} ${s.until} ${s.publicKey} ${s.authenticatorData} ${s.clientDataJSON} ${s.signature}`;
  }
  return `Answer-session-off: ${s.id} ${s.from} ${s.publicKey} ${s.deviceSignature} ${s.deviceKey} ${s.switch} ${s.key} ${s.switchFrom} ${s.authenticatorData} ${s.clientDataJSON} ${s.signature}`;
}

/**
 * The mark of a checked answer, or null unless the reference is the item's.
 * @param {SpoolAnswer} a
 * @param {unknown} itemRef
 * @returns {string | null}
 */
function libAnswerLine(a, itemRef) {
  if (hasBarred(a.text)) return null;
  if (typeof itemRef !== 'string' || itemRef.length > LIB_REF_MAX || itemRef !== libRefOf(a.item)) return null;
  return `Answer-${a.kind}: ${itemRef}: ${a.choice} ${JSON.stringify(a.text)} (${a.day}) ${a.id} ${a.rev} ${a.builtFrom} ${a.session} ${a.signature}`;
}

/**
 * The session mark: `Answer-session` on, `Answer-session-off` off. Null unless the session is of its shape.
 * @param {unknown} s
 * @returns {string | null}
 */
export function sessionMark(s) {
  const c = certificateOf(s);
  return c === null ? null : libSessionLine(c);
}

/**
 * The answer's mark. Null unless the answer is of its shape and `itemRef` is its item's reference.
 * @param {unknown} a
 * @param {unknown} itemRef
 * @returns {string | null}
 */
export function answerMark(a, itemRef) {
  const c = libAnswerOf(a);
  return c === null ? null : libAnswerLine(c, itemRef);
}

/** @type {Record<string, string>} */
const LIB_FORMS = {
  tap: 'By tap',
  confirmed: 'By tap, confirmed',
  'tap-off': 'By tap, with the check off',
  'confirmed-off': 'By tap, confirmed, with the check off',
};

/**
 * The Answer line of a kind, text, day and id already checked.
 * @param {string} kind
 * @param {string} text
 * @param {string} day
 * @param {string} id
 * @returns {string | null}
 */
function libAnswerText(kind, text, day, id) {
  if (hasBarred(text)) return null;
  return `${LIB_FORMS[kind]}, ${JSON.stringify(text)}, ${day}, ${id}`;
}

/**
 * The Answer line of a spool answer, or null unless it is of its shape.
 * @param {unknown} a
 * @returns {string | null}
 */
export function answerLine(a) {
  const c = libAnswerOf(a);
  return c === null ? null : libAnswerText(c.kind, c.text, c.day, c.id);
}

/**
 * The string a JSON text holds, or null when it is not a JSON string.
 * @param {string} middle
 * @returns {string | null}
 */
function libJsonString(middle) {
  if (middle.length < 2 || middle.length > LIB_JSON_MAX || middle[0] !== '"' || middle[middle.length - 1] !== '"') return null;
  try {
    const v = JSON.parse(middle);
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

const LIB_TAIL_RE = /^ \((\d{4}-\d{2}-\d{2})\) ([0-9A-HJKMNP-TV-Z]{26}) ([0-9a-f]{64}) ([0-9a-f]{40}) ([0-9A-HJKMNP-TV-Z]{26}) ([A-Za-z0-9_-]{86})$/;
/** The id shape of format/display.ts (`ID_RE`). An item's reference is its id. */
const LIB_ID_RE = /^[a-z0-9][a-z0-9._#-]{0,95}$/;

/**
 * The reference an item id stands for, which is the id itself, or null for an id not of its shape.
 * The same reading takes a line's reference back to its item.
 * @param {string} id
 * @returns {string | null}
 */
function libRefOf(id) {
  return LIB_ID_RE.test(id) ? id : null;
}

/**
 * An answer mark, parsed. Null unless re-forming the parsed answer gives back exactly the line.
 * @param {string} line
 * @returns {ParsedMark | null}
 */
function libParseAnswerMark(line) {
  if (line.length <= LIB_TAIL_LEN) return null;
  const kind = ANSWER_KINDS.find((k) => line.startsWith(`Answer-${k}: `));
  if (kind === undefined) return null;
  const afterName = line.slice(`Answer-${kind}: `.length, line.length - LIB_TAIL_LEN);
  const colon = afterName.indexOf(': ');
  if (colon < 0) return null;
  const itemRef = afterName.slice(0, colon);
  const item = libRefOf(itemRef);
  if (item === null) return null;
  const afterRef = afterName.slice(colon + 2);
  let choice;
  let middle;
  if (afterRef.startsWith('proposed ')) {
    choice = 'proposed';
    middle = afterRef.slice('proposed '.length);
  } else if (afterRef.startsWith('option ')) {
    choice = 'option';
    middle = afterRef.slice('option '.length);
  } else {
    return null;
  }
  const text = libJsonString(middle);
  if (text === null) return null;
  const tail = LIB_TAIL_RE.exec(line.slice(line.length - LIB_TAIL_LEN));
  if (tail === null) return null;
  const candidate = {
    id: tail[2], session: tail[5], item, kind, choice, text,
    day: tail[1], rev: tail[3], builtFrom: tail[4], signature: tail[6],
  };
  const answer = libAnswerOf(candidate);
  if (answer === null) return null;
  return libAnswerLine(answer, itemRef) === line ? { name: 'answer', answer, ref: itemRef } : null;
}

/**
 * A session mark, parsed. Null unless re-forming the parsed session gives back exactly the line.
 * @param {string} line
 * @returns {ParsedMark | null}
 */
function libParseSessionMark(line) {
  /** @type {'session' | 'session-off'} */
  let name;
  let prefix;
  let names;
  if (line.startsWith('Answer-session: ')) {
    name = 'session';
    prefix = 'Answer-session: ';
    names = ['id', 'key', 'from', 'until', 'publicKey', 'authenticatorData', 'clientDataJSON', 'signature'];
  } else if (line.startsWith('Answer-session-off: ')) {
    name = 'session-off';
    prefix = 'Answer-session-off: ';
    names = ['id', 'from', 'publicKey', 'deviceSignature', 'deviceKey', 'switch', 'key', 'switchFrom', 'authenticatorData', 'clientDataJSON', 'signature'];
  } else {
    return null;
  }
  const parts = line.slice(prefix.length).split(' ');
  if (parts.length !== names.length) return null;
  /** @type {Record<string, unknown>} */
  const c = name === 'session'
    ? { mode: 'on', deviceKey: null, deviceSignature: null, switch: null, switchFrom: null }
    : { mode: 'off', until: '-' };
  names.forEach((n, i) => { c[n] = parts[i]; });
  const session = certificateOf(c);
  if (session === null) return null;
  return libSessionLine(session) === line ? { name, session } : null;
}

/**
 * Parse one mark line, in its one spelling: the name matched exactly, one space after the
 * colon, the text a JSON string. Null unless re-forming the parsed value gives back the line.
 * @param {unknown} line
 * @returns {ParsedMark | null}
 */
export function parseMark(line) {
  try {
    if (typeof line !== 'string') return null;
    let parsed;
    if (line.startsWith('Answer-session')) {
      if (line.length > LIB_SESSION_LINE_MAX) return null;
      parsed = libParseSessionMark(line);
    } else {
      if (line.length > LIB_ANSWER_LINE_MAX) return null;
      parsed = libParseAnswerMark(line);
    }
    // The scan runs last, on a line already of its one shape; the forms refuse a barred text too.
    return parsed !== null && !hasBarred(line) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Parse an Answer line in its one spelling. Null for a typed form and any other spelling.
 * @param {unknown} text
 * @returns {{ kind: 'tap' | 'confirmed' | 'tap-off' | 'confirmed-off', text: string, day: string, id: string } | null}
 */
export function parseAnswerLine(text) {
  try {
    if (typeof text !== 'string' || text.length > LIB_LINE_MAX || text.length <= LIB_LINE_TAIL_LEN) return null;
    const tail = /^, (\d{4}-\d{2}-\d{2}), ([0-9A-HJKMNP-TV-Z]{26})$/.exec(text.slice(text.length - LIB_LINE_TAIL_LEN));
    if (tail === null) return null;
    const day = tail[1];
    const id = tail[2];
    if (!libRealDay(day)) return null;
    for (const kind of ANSWER_KINDS) {
      const head = `${LIB_FORMS[kind]}, `;
      // One form begins another, so the opening quote of the text is part of what is matched.
      if (!text.startsWith(`${head}"`)) continue;
      const body = libJsonString(text.slice(head.length, text.length - LIB_LINE_TAIL_LEN));
      if (body === null || body.length > LIB_TEXT_MAX) return null;
      return libAnswerText(kind, body, day, id) === text && !hasBarred(text) ? { kind, text: body, day, id } : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * A list of lines, copied once through its own data properties, or null.
 * @param {unknown} lines
 * @returns {unknown[] | null}
 */
function libListOf(lines) {
  if (!Array.isArray(lines)) return null;
  const n = lines.length;
  if (typeof n !== 'number') return null;
  /** @type {unknown[]} */
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = Object.getOwnPropertyDescriptor(lines, String(i));
    out.push(d !== undefined && 'value' in d ? d.value : { missing: true });
  }
  return out;
}

/**
 * The rules for a landing's marks, and the exact names with no leading white space:
 * a line holding a barred character, anywhere in the block and whether or not it starts with
 * `answer-`, is refused; so is a line that starts with white space; a line that starts with
 * `answer-` in any case must parse (so a line with any other `Answer-` name is refused); one session line per id; every answer names a session that has a line, of the
 * mode its kind needs; every session line is named by an answer; one answer id once. Other lines
 * are left alone. `ok` is what counts. `line` is the index of the first line at fault in two stages:
 * the first line that fails alone (a non-string, a barred character, leading white space, a
 * `answer-` line that does not parse), and only when every line stands alone, the first line a
 * rule between lines faults (a repeated session id or answer id, an answer naming no session line
 * or one of the wrong mode, a session line no answer names). It is -1 for the block as a whole.
 * Stage order changes only the index, never `ok`.
 * @param {unknown} lines
 * @returns {{ ok: true, sessions: SpoolSession[], answers: { answer: SpoolAnswer, ref: string }[] } | { ok: false, line: number }}
 */
export function parseMarks(lines) {
  try {
    const list = libListOf(lines);
    if (list === null) return { ok: false, line: -1 };
    /** @type {number[]} */
    const faults = [];
    /** @type {{ at: number, name: 'session' | 'session-off', session: SpoolSession }[]} */
    const sessions = [];
    /** @type {{ at: number, answer: SpoolAnswer, ref: string }[]} */
    const answers = [];
    list.forEach((line, i) => {
      if (typeof line !== 'string') { faults.push(i); return; }
      if (line.length > LIB_BLOCK_LINE_MAX || hasBarred(line) || /^\s/.test(line)) { faults.push(i); return; }
      if (!/^answer-/i.test(line)) return;
      const p = parseMark(line);
      if (p === null) { faults.push(i); return; }
      if (p.name === 'answer') answers.push({ at: i, answer: p.answer, ref: p.ref });
      else sessions.push({ at: i, name: p.name, session: p.session });
    });
    // A line that fails alone is reported first, so a later rule is never blamed for what that line hides.
    if (faults.length > 0) return { ok: false, line: Math.min(...faults) };
    /** @type {Map<string, { at: number, name: string }>} */
    const byId = new Map();
    for (const s of sessions) {
      if (byId.has(s.session.id)) faults.push(s.at);
      else byId.set(s.session.id, { at: s.at, name: s.name });
    }
    /** @type {Set<string>} */
    const named = new Set();
    /** @type {Set<string>} */
    const ids = new Set();
    for (const a of answers) {
      if (ids.has(a.answer.id)) faults.push(a.at);
      ids.add(a.answer.id);
      const s = byId.get(a.answer.session);
      if (s === undefined) { faults.push(a.at); continue; }
      const off = a.answer.kind === 'tap-off' || a.answer.kind === 'confirmed-off';
      named.add(a.answer.session);
      if (off !== (s.name === 'session-off')) faults.push(a.at);
    }
    for (const s of sessions) if (!named.has(s.session.id) && byId.get(s.session.id)?.at === s.at) faults.push(s.at);
    if (faults.length > 0) return { ok: false, line: Math.min(...faults) };
    return {
      ok: true,
      sessions: sessions.map((s) => s.session),
      answers: answers.map((a) => ({ answer: a.answer, ref: a.ref })),
    };
  } catch {
    return { ok: false, line: -1 };
  }
}

/**
 * The lines of a landing, made out of the `{ answer, session }` passes: one session line per session id in
 * first-named order, then the answer lines in the given order. Null when two different sessions
 * share an id, an answer's session is not its session's id, an answer's mode does not match its
 * session, one answer id appears twice, or any line fails to form.
 * @param {unknown} passes
 * @returns {string[] | null}
 */
export function landingMarks(passes) {
  try {
    const list = libListOf(passes);
    if (list === null) return null;
    /** @type {Map<string, string>} */
    const sessionLines = new Map();
    /** @type {string[]} */
    const answerLines = [];
    /** @type {Set<string>} */
    const ids = new Set();
    for (const pass of list) {
      const v = plainCopy(pass, ['answer', 'session']);
      if (v === null) return null;
      const answer = libAnswerOf(v.answer);
      const session = certificateOf(v.session);
      if (answer === null || session === null) return null;
      if (answer.session !== session.id) return null;
      const off = answer.kind === 'tap-off' || answer.kind === 'confirmed-off';
      if (off !== (session.mode === 'off')) return null;
      if (ids.has(answer.id)) return null;
      ids.add(answer.id);
      const sLine = libSessionLine(session);
      const had = sessionLines.get(session.id);
      if (had !== undefined && had !== sLine) return null;
      if (had === undefined) sessionLines.set(session.id, sLine);
      const aLine = libAnswerLine(answer, libRefOf(answer.item));
      if (aLine === null) return null;
      answerLines.push(aLine);
    }
    return [...sessionLines.values(), ...answerLines];
  } catch {
    return null;
  }
}

/** @typedef {(bytes: Uint8Array) => Promise<Uint8Array>} LibSha256 */
/** @typedef {(spki: Uint8Array, der: Uint8Array, message: Uint8Array) => Promise<boolean>} LibVerifyDer */
/** @typedef {(rawPublicKey: Uint8Array, rawSignature: Uint8Array, message: Uint8Array) => Promise<boolean>} LibVerifyRaw */
/** @typedef {{ spki: string, from: string, until: string | null }} LibKeyFileEntry */
/** @typedef {{ sha256: LibSha256, verifyDer: LibVerifyDer, verifyRaw: LibVerifyRaw }} CheckCrypto */
/** @typedef {{ item: string, fields: { name: string, text: string }[], place?: string }} Entry */
/** @typedef {{ answer: SpoolAnswer, session: SpoolSession, project: string, hostname: string, keys: LibKeyFileEntry[], entryNow: Entry | null, entryAt: Entry | null, onMain: boolean, days: { built: string, next: string | null, landing: string }, usedIds: Set<string>, sessionsOnMain: Map<string, string> }} CheckInput */

const LIB_INPUT_KEYS = ['answer', 'session', 'project', 'hostname', 'keys', 'entryNow', 'entryAt', 'onMain', 'days', 'usedIds', 'sessionsOnMain'];
const LIB_CERT_CTX_KEYS = ['project', 'hostname', 'keys', 'sessionsOnMain'];

/**
 * Check 1: the certificate. Gives the reason it fails, or null when it passes.
 * Every field is read once from an own data property; nothing throws out, and a throw gives the
 * reason of the step it came from. That a session id has one certificate is checked here, by the
 * session's own line; its names, times, key and signatures are `certificateFault`'s.
 *
 * An off certificate's day is signed only by the device key, so one backdated past a retirement
 * passes here. Whoever delivers the answer has to guard against that.
 *
 * `ctx` is exactly `{ project, hostname, keys, sessionsOnMain }` and `crypto` exactly its 3 functions,
 * as plain objects of data properties (see `checkAnswer`); anything else gives `signature`.
 * @param {unknown} session
 * @param {unknown} ctx `{ project, hostname, keys, sessionsOnMain }`
 * @param {unknown} crypto
 * @param {string} zone the time zone of the site's day; there is no default
 * @returns {Promise<string | null>}
 */
export async function certificateReason(session, ctx, crypto, zone) {
  let step = 'signature';
  try {
    const s = certificateOf(session);
    const c = plainCopy(ctx, LIB_CERT_CTX_KEYS);
    const cr = cryptoCopy(crypto);
    if (s === null || c === null || cr === null) return 'signature';
    const { project, hostname, keys, sessionsOnMain } = c;

    // One certificate per session id. The map is read through Map.prototype, so an own `get` or `has` cannot answer for it.
    step = 'session';
    if (typeof sessionsOnMain !== 'object' || sessionsOnMain === null || Object.getPrototypeOf(sessionsOnMain) !== Map.prototype) return 'session';
    const held = /** @type {Map<string, string>} */ (sessionsOnMain);
    if (Map.prototype.has.call(held, s.id)) {
      const line = Map.prototype.get.call(held, s.id);
      if (typeof line !== 'string' || line !== libSessionLine(s)) return 'session';
    }

    // The names and times, the key of the day, and the signatures.
    step = 'signature';
    return await certificateFault(s, { project, hostname, keys, timeZone: zone }, cr);
  } catch {
    return step;
  }
}

/**
 * The checks of one answer, in order; the first that fails gives its reason, one of the receipt reasons.
 * Never rejects.
 *
 * The exact-keys rule: `input` is a plain object (prototype `Object.prototype` or null) with exactly
 * its 11 own data keys (`answer session project hostname keys entryNow entryAt onMain days usedIds
 * sessionsOnMain`), and `crypto` exactly its 3 (`sha256 verifyDer verifyRaw`, each a function). A
 * getter, an extra key, a class instance or another prototype is refused, as `signature`, and never
 * called. Callers build both as object literals.
 * `zone` is the time zone of the site's day; there is no default.
 * @param {unknown} input
 * @param {unknown} crypto
 * @param {string} zone
 * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
 */
export async function checkAnswer(input, crypto, zone) {
  let step = 'signature';
  /** @param {string} reason */
  const refuse = (reason) => ({ ok: /** @type {const} */ (false), reason });
  try {
    // Both are ordinary objects of data properties, read once.
    const v = plainCopy(input, LIB_INPUT_KEYS);
    const cr = cryptoCopy(crypto);
    if (v === null || cr === null) return refuse('signature');
    const { project, hostname, keys, sessionsOnMain } = v;
    // The shapes, before any hash.
    step = 'answer-signature';
    const answer = libAnswerOf(v.answer);
    if (answer === null) return refuse('answer-signature');
    step = 'signature';
    const session = certificateOf(v.session);
    if (session === null) return refuse('signature');
    // The answer names this session, in its mode.
    step = 'session';
    const off = answer.kind === 'tap-off' || answer.kind === 'confirmed-off';
    if (answer.session !== session.id || off !== (session.mode === 'off')) return refuse('session');
    // The certificate.
    const reason = await certificateReason(session, { project, hostname, keys, sessionsOnMain }, cr, zone);
    if (reason !== null) return refuse(reason);
    // 2: the answer's signature, under the session's key.
    step = 'answer-signature';
    const { id, item, kind, choice, text, day, builtFrom } = answer;
    const answerRev = answer.rev;
    const hash = await answerHash({ id, project: /** @type {string} */ (project), item, kind, choice, text, day, rev: answerRev, builtFrom }, cr.sha256);
    if ((await verifyRawSignature(session.publicKey, answer.signature, answerMessage(session.id, hash), cr.verifyRaw)) !== true) return refuse('answer-signature');
    // 3: the item is still waiting. The entry is checked before it is read, so nothing is coerced.
    step = 'not-waiting';
    const now = libEntryOf(v.entryNow);
    if (now === null || now.item !== item) return refuse('not-waiting');
    const fieldsNow = now.fields;
    // 4: the kind the entry asks for.
    step = 'kind';
    if (kindOf(fieldsNow) !== (kind === 'tap' || kind === 'tap-off' ? 'tap' : 'confirm')) return refuse('kind');
    // 5: the entry now is the entry that was answered.
    step = 'changed';
    if (checkFieldsV2(fieldsNow) !== null || (await rev(/** @type {string} */ (project), item, fieldsNow, cr.sha256)) !== answerRev) return refuse('changed');
    // 6: the entry as built, on main's first-parent line.
    step = 'not-on-main';
    if (v.onMain !== true) return refuse('not-on-main');
    step = 'changed';
    const at = libEntryOf(v.entryAt);
    if (at === null || at.item !== item || (await rev(/** @type {string} */ (project), item, at.fields, cr.sha256)) !== answerRev) return refuse('changed');
    // 7: the days. The landing stands in for the next build while there is none.
    step = 'before-display';
    const days = plainCopy(v.days, LIB_DAYS_KEYS);
    if (days === null || !libRealDay(days.built) || !libRealDay(days.landing) || (days.next !== null && !libRealDay(days.next))) return refuse('before-display');
    const built = /** @type {string} */ (days.built);
    const landing = /** @type {string} */ (days.landing);
    const next = /** @type {string | null} */ (days.next);
    const lowest = libAddDays(built, -1);
    if (lowest === null || day < lowest) return refuse('before-display');
    step = 'behind';
    const highest = libAddDays(next ?? landing, 2);
    if (highest === null || day > highest) return refuse('behind');
    step = 'too-old';
    const latest = libAddDays(day, 7);
    if (latest === null || landing < day || landing > latest) return refuse('too-old');
    step = 'outside-session';
    if (!sessionDaysOk({ mode: session.mode, from: session.from, until: session.until }, day, zone)) return refuse('outside-session');
    // 8: the text is the one the choice names.
    step = 'text';
    if (text === '' || !isChoiceText(fieldsNow, choice, text)) return refuse('text');
    // 9: nothing barred in the entry or the text.
    step = 'barred';
    if (!answerable(fieldsNow) || hasBarred(text)) return refuse('barred');
    // 10: the id is not one already answered. Exactly a Set, read through Set.prototype.
    step = 'answered';
    const used = v.usedIds;
    if (typeof used !== 'object' || used === null || Object.getPrototypeOf(used) !== Set.prototype || Set.prototype.has.call(used, id)) return refuse('answered');
    // Last: an answer given with the check off counts only while the dashboard says so.
    step = 'check-off';
    if (off && !CHECK_OFF_COUNTS) return refuse('check-off');
    return { ok: true };
  } catch {
    return refuse(step);
  }
}
