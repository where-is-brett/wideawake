// @ts-check
// Text helpers for drawing record text: marks removed, and the first sentence cut. Imports nothing.

/** Each pass shortens the text where it matches; a captured leading character stands in for a lookbehind. */
/** @type {[RegExp, string][]} */
const PASSES = [
  [/(^|[^`])(`+)([^`\n]+)\2(?!`)/g, '$1$3'],
  [/(^|[^\p{L}\p{N}_])\*\*(?=[\p{L}\p{N}\p{Ps}\p{Pi}"'])([^\n]*?[\p{L}\p{N}\p{Pe}\p{Pf}"'.:!?%])\*\*(?![\p{L}\p{N}_]|\.[\p{L}\p{N}_])/gu, '$1$2'],
  [/(^|[^\p{L}\p{N}_])__(?=[\p{L}\p{N}\p{Ps}\p{Pi}"'])([^\n]*?[\p{L}\p{N}\p{Pe}\p{Pf}"'.:!?%])__(?![\p{L}\p{N}_]|\.[\p{L}\p{N}_])/gu, '$1$2'],
  [/(^|[^\p{L}\p{N}_*])\*(?=[^\s*.])([^*\n]*?[^\s*])\*(?![\p{L}\p{N}_*])/gu, '$1$2'],
  [/(^|[^\p{L}\p{N}_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\p{L}\p{N}_])/gu, '$1$2'],
];

/**
 * Links and images become their labels. A link must not follow a letter, digit, `_`, `)` or `]` (so `a[b](c)` and `f()[0](x)` stay as typed),
 * judged on the text as typed, so two adjacent links both go (the first one's label does not block the second).
 * @param {string} text
 * @returns {string}
 */
function links(text) {
  let out = '';
  let last = 0;
  let prevEnd = -1;
  for (const m of text.matchAll(/(!?)\[([^\[\]\n]+)\]\(([^()\n]*)\)/gu)) {
    const at = m.index;
    const before = text.slice(Math.max(0, at - 2), at);
    // A link also may not follow a closing bracket, unless that bracket ends the link matched just before it.
    const afterLink = at === prevEnd;
    const open = at === 0 || !(/[\p{L}\p{N}_]$/u.test(before) || (!m[1] && !afterLink && /[)\]]$/.test(before)));
    prevEnd = at + m[0].length;
    if (!open && !m[1]) continue;
    // After a word character an image's `!` stays, and the link itself is replaced (as before the `!` was a mark).
    out += text.slice(last, at) + (open ? '' : '!') + m[2];
    last = at + m[0].length;
  }
  return out + text.slice(last);
}

/**
 * The text with paired marks removed. Repeats until a round changes nothing, so it is idempotent.
 * @param {string} text
 * @returns {string}
 */
export function plain(text) {
  let out = text;
  for (;;) {
    let next = links(out);
    for (const [re, to] of PASSES) next = next.replace(re, to);
    if (next === out) return out;
    out = next;
  }
}

/** The longest stretch given to `plain` at once; its passes are quadratic, so this bounds the cost. */
const PIECE = 2000;
/** How much of a text Home reads for its one line of state. */
export const HEAD = 400;

/**
 * Where to cut text longer than `max`: after the last white space within the first `max` characters,
 * else at `max`, never between the two halves of a surrogate pair.
 * @param {string} text
 * @param {number} max
 * @returns {number}
 */
function cutAt(text, max) {
  for (let i = max - 1; i > 0; i--) {
    if (/\s/.test(text[i])) return i + 1;
  }
  const c = text.charCodeAt(max - 1);
  return c >= 0xd800 && c <= 0xdbff ? max - 1 : max;
}

/**
 * `plain` on pieces: the text split after each line break, any piece over 2,000 characters split again at white space,
 * each piece through `plain`. The same as `plain` unless a piece needs a forced cut; a mark pair that straddles
 * such a cut stays as typed.
 * @param {string} text
 * @returns {string}
 */
export function plainLong(text) {
  let out = '';
  let start = 0;
  while (start < text.length) {
    const nl = text.indexOf('\n', start);
    let end = nl < 0 ? text.length : nl + 1;
    while (end - start > PIECE) {
      const cut = start + cutAt(text.slice(start, start + PIECE), PIECE);
      out += plain(text.slice(start, cut));
      start = cut;
    }
    out += plain(text.slice(start, end));
    start = end;
  }
  return out;
}

/**
 * The first sentence or line of the first 400 characters of the raw text, the cut moved back to white space.
 * The same as `oneLine` when the first sentence and its line end within that head.
 * @param {string} text
 * @returns {string}
 */
export function headLine(text) {
  return oneLine(text.length > HEAD ? text.slice(0, cutAt(text, HEAD)) : text);
}

/**
 * The first sentence or first line of the plain text, white space collapsed.
 * @param {string} text
 * @returns {string}
 */
export function oneLine(text) {
  const p = plain(text).trim();
  const line = p.split(/[\r\n]/)[0];
  const spaced = line.replace(/\s+/g, ' ').trimEnd();
  for (const m of spaced.matchAll(/[.!?](?= [\p{Lu}\p{Nd}])/gu)) {
    // A stop after a token of only digits or one letter is a list number or an initial, not a sentence end.
    const before = spaced.slice(0, m.index).split(' ').pop() ?? '';
    if (m[0] === '.' && /^(\p{N}+|\p{L})$/u.test(before)) continue;
    return spaced.slice(0, m.index + 1);
  }
  return spaced;
}
