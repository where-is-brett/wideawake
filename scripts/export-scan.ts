import { classify, escapeRegex, pathKey } from './export-lists.ts';
import type { Lists, Matcher } from './export-lists.ts';

export type Kind =
  | 'private-word'
  | 'old-name'
  | 'private-host'
  | 'private-id'
  | 'label'
  | 'home-path'
  | 'email'
  | 'account-host'
  | 'host'
  | 'id-shape'
  | 'ip-address'
  | 'key-shape'
  | 'time-zone'
  | 'ai-attribution'
  | 'invisible'
  | 'binary'
  | 'image-metadata'
  | 'link'
  | 'unlisted-path'
  | 'changelog'
  | 'approval'
  | 'metadata';

export type Finding = { path: string; line: number; kind: Kind; decoded?: true };

const JOIN = new RegExp(
  [
    '(["\'`])[ \\t]*[+][ \\t]*//[^\\n]{0,400}\\r?\\n[ \\t]*[+]?[ \\t]*(["\'`])',
    '(["\'`])[ \\t]*[)]?\\s*[.][ \\t]*concat[ \\t]*[(][ \\t]*(["\'`])',
    '[$][{][^{}\\n]*[}]',
    '(["\'`])[ \\t]*[+]?[ \\t]*(\\r?\\n)?[ \\t]*[+]?[ \\t]*(["\'`])',
  ].join('|'),
  'g',
);
// The first-round pass: plain literal joins only.
const JOIN_PLAIN = /(["'`])[ \t]*[+]?[ \t]*(\r?\n)?[ \t]*[+]?[ \t]*(["'`])/g;
const MIN_LETTERS = 5;
const LETTER = /^\p{L}$/u;
const LETTER_OR_DIGIT = /^[\p{L}\p{N}]$/u;
const MARK = /\p{M}/gu;

// Fold one code point: NFKD, marks dropped, lower-cased, final sigma made plain.
function foldPoint(ch: string): string {
  return ch.normalize('NFKD').replace(MARK, '').toLowerCase().replace(/\u03c2/g, '\u03c3').replace(/\u0131/g, 'i');
}

type Folded = { text: string; map: number[] };

function fold(text: string, keep: RegExp): Folded {
  let out = '';
  const map: number[] = [];
  let offset = 0;
  for (const ch of text) {
    for (const piece of foldPoint(ch)) {
      if (piece.match(keep) === null) continue;
      for (let k = 0; k < piece.length; k++) map.push(offset);
      out += piece;
    }
    offset += ch.length;
  }
  return { text: out, map };
}

function hasMatch(text: string, re: RegExp): number {
  const first = text.matchAll(re).next();
  return first.done ? -1 : (first.value.index ?? 0);
}

function groups(lists: Lists): [Kind, Matcher[], boolean][] {
  return [
    ['private-word', lists.words, true],
    ['old-name', lists.oldNames, true],
    ['private-host', lists.hosts, false],
    ['private-id', lists.ids, false],
    ['label', lists.labels, false],
  ];
}

const HOME_PATH =
  /(?:[/]Users[/]|[/]home[/]|[A-Za-z]:[\\]Users[\\]|-Users-|[\\][/]Users[\\][/]|%2[Ff]Users%2[Ff])([A-Za-z0-9._]+)/g;
// The whole name after /Users/ or /home/: up to the next slash, white space, quote, bracket or backslash.
const HOME_WHOLE = /[/](?:Users|home)[/]([^/\s'"`()[\]{}<>\\]+)/g;
export const HOME_ALLOWED = ['owner', 'someone', 'shared', 'example', 'user', 'runner'];
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@([A-Za-z0-9-]+(?:[.][A-Za-z0-9-]+)*[.][A-Za-z]{2,})/g;
const EMAIL_ZONES = ['example.com', 'example.net', 'example.org'];
const EMAIL_TLDS = ['.test', '.example', '.invalid', '.localhost'];
const ACCOUNT_HOST =
  /(?<![A-Za-z0-9-])([a-z0-9-]+)[.](?:workers[.]dev|pages[.]dev|cloudflareaccess[.]com|r2[.]dev|vercel[.]app|netlify[.]app|fly[.]dev|herokuapp[.]com|github[.]io)/gi;
const CONFIG_EXT = /[.](?:toml|jsonc?|ya?ml|ini|conf|env|vars)$/i;
// A UUID in code is left to the ids list; only settings files and messages flag the shape.
const UUID = /(?<![0-9A-Fa-f])[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}(?![0-9A-Fa-f])/g;
const HEX_RUN = /(?<![0-9A-Fa-f])[0-9A-Fa-f]{32,}(?![0-9A-Fa-f])/g;
const HEX_32 = /(?<![0-9A-Fa-f])[0-9A-Fa-f]{32}(?![0-9A-Fa-f])/g;
// Four numbers of up to three digits. A dot may be escaped with one or two backslashes, or
// written '[.]'. Not after a digit, a digit and a dot, or a 'v' with no letter before it, nor
// before a digit or a dot and a digit: those are versions or longer dotted runs.
const DOT = String.raw`(?:\\{0,2}[.]|\[[.]\])`;
const IPV4 = new RegExp(
  String.raw`(?<![0-9]|[0-9]${DOT}|(?<!\p{L})[vV])(?:[0-9]{1,3}${DOT}){3}[0-9]{1,3}(?![0-9]|${DOT}[0-9])`,
  'gu',
);
const DOTS = new RegExp(DOT, 'u');
// GitHub's installation tokens of the newer form, 'ghs_', the app's number, '_' and a JWT, and
// a JWT on its own. The first is known by the start of its JWT, so that a token that goes on over
// the next line is still found.
export const TOKEN_FORMS = [
  /ghs_[0-9]+_eyJ/g,
  /eyJ[A-Za-z0-9_-]{4,}[.][A-Za-z0-9_-]{4,}[.][A-Za-z0-9_-]{4,}/g,
];
export const KEY_PATTERNS = [
  ...TOKEN_FORMS,
  /-----[ ]*BEGIN(?! PUBLIC KEY-----)[ A-Z0-9]*-----/gi,
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}/g,
  /(?<![A-Za-z0-9_-])sk_live_[A-Za-z0-9]{10,}/g,
  /gh[pousr]_[A-Za-z0-9]{30,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /xox[abprs]-[A-Za-z0-9-]{10,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /AIza[0-9A-Za-z_-]{35}/g,
  /glpat-[A-Za-z0-9_-]{20,}/g,
];
// Left to the lists and the fresh read: a key of only lower-case letters and digits,
// or only upper-case letters and digits, and any hex run outside config files,
// because commit ids look the same.
const LONG_RUN = /[A-Za-z0-9+/_-]{32,}={0,2}/g;
// The fixed DER header of a P-256 public key: public, the same in every key.
const P256_HEADER = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE';
// The base64 and base64url alphabets as one string: fixed, public, in every encoder.
const BASE64_ALPHABETS = [
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_',
];
const INTEGRITY = ['sha512-', 'sha384-', 'sha256-', 'sha1-'];
const ATTRIBUTION = [
  /^[ \t>*-]*Co-Authored-By:/i,
  /generated +(?:with|by) +(?:[[])?(?:claude|chatgpt|copilot|gemini|an? ai|ai)(?![a-z])/i,
  /claude-(?:opus|sonnet|haiku|fable|instant|[0-9])/i,
  /(?<![a-z])gpt-[0-9]/i,
  /(?:claude|gpt|gemini) (?:opus|sonnet|haiku|fable|[0-9])/i,
  /noreply@anthropic[.]com/i,
  // A link to an agent session: a dot or slash may be escaped or doubled, the host may hold a port.
  /claude(?:\\{0,2}[.]|\[[.]\])ai(?::[0-9]+)?(?:\\{0,2}[/])+code(?:\\{0,2}[/])+session/i,
];
const INVISIBLE =
  /[\u{0}-\u{8}\u{B}\u{C}\u{E}-\u{1F}\u{7F}-\u{9F}\u{AD}\u{200B}-\u{200F}\u{2028}\u{2029}\u{202A}-\u{202E}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{FEFF}\u{FE00}-\u{FE0F}\u{E0000}-\u{E007F}]/u;

function underVectors(path: string, lists: Lists): boolean {
  return lists.vectors.some((v) => (v.endsWith('/') ? path.startsWith(v) : path === v));
}

// Loopback, unspecified, private, link-local, documentation and broadcast addresses.
function reservedAddress(a: number, b: number, c: number, d: number): boolean {
  const all = (n: number): boolean => a === n && b === n && c === n && d === n;
  if (all(0) || all(255) || a === 10 || a === 127) return true;
  if ((a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return true;
  return (
    (a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)
  );
}

// Where each address that is not reserved starts.
function addressesAt(text: string): number[] {
  const at: number[] = [];
  for (const m of text.matchAll(IPV4)) {
    const [a, b, c, d] = m[0].split(DOTS).map(Number);
    if (Math.max(a, b, c, d) <= 255 && !reservedAddress(a, b, c, d)) at.push(m.index ?? 0);
  }
  return at;
}

const PATH_RUN = /[\p{L}\p{N}_./-]+/gu;

// True when the line names a path under a private entry and that path is not public. An entry
// starts at a path boundary: an '_' counts as one when no letter or digit stands before it.
// An entry with no slash at all must also be a whole word that holds a dot or is longer than
// 8 characters, so that a common word does not stop a message. A folder entry with a slash
// inside it also matches without its last slash. The whole path around a match is judged once.
export function namesPrivate(line: string, lists: Lists): boolean {
  const text = pathKey(line);
  const open = { allow: lists.allow.map(pathKey), private: lists.private.map(pathKey) };
  const published = new Set([...(lists.documents?.keys() ?? [])].map(pathKey));
  const isPublic = (path: string): boolean => {
    // Without a leading './' and the dots and '_' that may end a sentence or italics.
    const ended = path.replace(/[._]+$/, '').replace(/^(?:[.][/])+/, '');
    // A private path stays private, whatever allow holds above it.
    if (classify(ended, open) === 'private' && !published.has(ended)) return false;
    // A closing '_' says the opening one is Markdown's, not part of the name.
    const named = /_[.]*$/.test(path) ? ended.replace(/^_+/, '').replace(/^(?:[.][/])+/, '') : ended;
    if (named.includes('..')) return false;
    if (published.has(named)) return true;
    // A private folder's own name is not public, though an allow entry holds the folder above.
    return classify(named, open) === 'allow' && !open.private.includes(`${named}/`);
  };
  const runs = Array.from(text.matchAll(PATH_RUN), (m) => [m.index ?? 0, (m.index ?? 0) + m[0].length]);
  return open.private.some((key) => {
    if (!key.includes('/') && !key.includes('.') && key.length <= 8) return false;
    const bare = key.endsWith('/') && key.slice(0, -1).includes('/') ? key.slice(0, -1) : key;
    const end = bare.endsWith('/') ? '' : '(?![\\p{L}\\p{N}-]|_+[\\p{L}\\p{N}]|[.]_*[\\p{L}\\p{N}])';
    const re = new RegExp(`(?<![\\p{L}\\p{N}.-]|[\\p{L}\\p{N}]_)${escapeRegex(bare)}${end}`, 'gu');
    let run = 0;
    let judged = 0;
    for (const m of text.matchAll(re)) {
      const from = m.index ?? 0;
      if (from < judged) continue;
      // The path runs from the start of the run the match begins in to the end of the one it ends in.
      const to = from + m[0].length;
      while (run < runs.length && runs[run][1] <= from) run++;
      let last = run;
      while (last < runs.length && runs[last][1] < to) last++;
      const start = Math.min(runs[run]?.[0] ?? from, from);
      judged = last < runs.length && runs[last][0] < to ? runs[last][1] : to;
      if (!isPublic(text.slice(start, judged))) return true;
    }
    return false;
  });
}

export function isConfigFile(path: string): boolean {
  const base = path.slice(path.lastIndexOf('/') + 1);
  return base.startsWith('.env') || base.match(CONFIG_EXT) !== null;
}

function hasLongKeyRun(line: string): boolean {
  for (const m of line.matchAll(LONG_RUN)) {
    const run = m[0];
    if (run === P256_HEADER || BASE64_ALPHABETS.includes(run)) continue;
    const plain = (s: string): boolean => /^[A-Za-z0-9+/]+={0,2}$/.test(s);
    if (
      INTEGRITY.some((p) => run.startsWith(p) && plain(run.slice(p.length)))
    )
      continue;
    if (run.match(/[0-9]/) && run.match(/[a-z]/) && run.match(/[A-Z]/)) return true;
  }
  return false;
}

// Host names outside the lists. A dotted IPv4 address belongs to ip-address. What still
// passes: an IPv6 address; a number as a host; an address followed by a dot and a port; a
// bare name in code files; a bare name whose last label is not in BARE_TLDS; a URL host with
// one label, or whose last label is not two or more letters; reserved names; a listed public
// service or its subdomain; a URL whose scheme is longer than 32 characters or glued to a
// letter or digit before it; a URL with no ':/' or ':\' after its scheme; a URL with one
// slash or with backslashes as its separator (https:/x, https:\\x); a provider host
// (account-host owns those); a name an owned list matches on that line; three or more slashes
// after the scheme; a non-ASCII host (cut at the first non-ASCII letter); a host glued to a
// file extension by a dot (its last label is not a TLD).
const URL_HOST = /(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9+.-]{0,31}:\\?\/\\?\/([^\s/?#\\]*)/g;
const BARE_NAME = /(?<![@A-Za-z0-9_-]|[A-Za-z0-9_-][.])[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+/g;
export const PROSE_EXT = /[.](?:md|markdown|txt|html|htm)$/i;
const BARE_TLDS = [
  'com', 'net', 'org', 'io', 'co', 'biz', 'dev', 'app', 'info', 'me', 'ai', 'uk', 'nl', 'de', 'eu',
  'cloud', 'xyz', 'site', 'tech',
];
const RESERVED_ENDS = ['.localhost', '.test', '.example', '.invalid'];
const RESERVED_ZONES = ['example.com', 'example.net', 'example.org'];
const PROVIDER_HOSTS = [
  'workers.dev', 'pages.dev', 'cloudflareaccess.com', 'r2.dev', 'vercel.app', 'netlify.app',
  'fly.dev', 'herokuapp.com', 'github.io',
];
// Public services the documents cite: [name, reason]. Each matches itself and its subdomains.
const PUBLIC_HOSTS: [string, string][] = [
  ['w3.org', 'web standards'],
  ['mozilla.org', 'web reference docs'],
  ['whatwg.org', 'web standards'],
  ['cloudflare.com', 'host platform docs and API'],
  ['claude.com', 'agent tool docs'],
  ['claude.ai', 'agent app'],
  ['anthropic.com', 'agent tool maker'],
  ['github.com', 'code host'],
  ['githubusercontent.com', 'code host raw files'],
  ['vercel.com', 'compared host'],
  ['turso.tech', 'compared store'],
  ['supabase.com', 'compared store'],
  ['apple.com', 'platform docs'],
  ['webkit.org', 'browser engine docs'],
  ['chrome.com', 'browser docs'],
  ['npmjs.org', 'package registry'],
  ['npmjs.com', 'package registry'],
  ['nodejs.org', 'runtime docs'],
  ['apache.org', 'licence text'],
  ['git-scm.com', 'git docs'],
  ['stackoverflow.com', 'cited answer'],
  ['stackexchange.com', 'cited answer'],
  ['developercertificate.org', 'sign-off text'],
  ['json-schema.org', "schema ids in the core's schema files"],
  ['bitbucket.org', 'a code host the origin check names'],
  ['gitlab.com', 'a code host the origin check names'],
];
// Public hosts that match only themselves, not their subdomains: [name, reason].
const EXACT_PUBLIC_HOSTS: [string, string][] = [
  ['contributor-covenant.org', 'code of conduct text'],
  ['www.contributor-covenant.org', 'code of conduct text'],
];

// Funding hosts npm writes into a lockfile: no host finding, but only in a file whose
// base name is exactly package-lock.json. Same match rule as PUBLIC_HOSTS.
const LOCKFILE_HOSTS: [string, string][] = [
  ['opencollective.com', 'funding links npm writes into package-lock.json'],
  ['tidelift.com', 'funding links npm writes into package-lock.json'],
  ['paypal.me', 'funding links npm writes into package-lock.json'],
];

function isOrEnds(name: string, zone: string): boolean {
  return name === zone || name.endsWith('.' + zone);
}

// lineOwned: the list matchers that match the line, worked out once per line.
export function hostCounts(name: string, lineOwned: Matcher[], filePath: string): boolean {
  if (name === 'localhost' || RESERVED_ENDS.some((t) => name.endsWith(t))) return false;
  if (RESERVED_ZONES.some((z) => isOrEnds(name, z))) return false;
  if (lineOwned.some((m) => hasMatch(name, m.re) >= 0)) return false;
  if (PROVIDER_HOSTS.some((z) => isOrEnds(name, z))) return false;
  if (PUBLIC_HOSTS.some(([z]) => isOrEnds(name, z))) return false;
  if (
    filePath.slice(filePath.lastIndexOf('/') + 1) === 'package-lock.json' &&
    LOCKFILE_HOSTS.some(([z]) => isOrEnds(name, z))
  ) {
    return false;
  }
  return true;
}

const MAX_CANDIDATES = 16;

// The names a captured run may stand for: leading '_', '-' and '.' are dropped; the run is
// split on '.'; each label holding '_' or '-', and the last label, ends a candidate, cut at
// its first '_' or '-'. A cut that leaves nothing ends the candidate at the label before it.
// A candidate counts only if its last label passes lastOk. At most MAX_CANDIDATES are tried.
function candidates(raw: string, lastOk: (last: string) => boolean): string[] {
  const labels = raw.replace(/^[_.-]+/, '').replace(/[.]+$/, '').split('.');
  if (EXACT_PUBLIC_HOSTS.some(([h]) => h === labels.join('.'))) return [];
  const out: string[] = [];
  for (let i = 0; i < labels.length; i++) {
    const isLast = i === labels.length - 1;
    if (!isLast && (out.length >= MAX_CANDIDATES || !/[_-]/.test(labels[i]))) continue;
    const cut = labels[i].split(/[_-]/)[0];
    const last = cut === '' ? labels[i - 1] : cut;
    if (last === undefined || !lastOk(last)) continue;
    out.push(labels.slice(0, i).concat(cut === '' ? [] : [cut]).join('.'));
  }
  return out;
}

const URL_LAST_OK = (last: string): boolean => /^[a-z]{2,}$/.test(last);
const BARE_LAST_OK = (last: string): boolean => BARE_TLDS.includes(last);

export function hostFound(path: string, line: string, lists: Lists): boolean {
  let lineOwned: Matcher[] | undefined;
  const counts = (name: string): boolean => {
    if (lineOwned === undefined) {
      const owned = [...lists.words, ...lists.oldNames, ...lists.hosts, ...lists.ids, ...lists.labels];
      lineOwned = owned.filter((m) => hasMatch(line, m.re) >= 0);
    }
    return name.includes('.') && hostCounts(name, lineOwned, path);
  };
  const mayHaveUrl = line.includes(':/') || line.includes(':\\');
  for (const m of mayHaveUrl ? line.matchAll(URL_HOST) : []) {
    const authority = m[1].toLowerCase();
    // The run at the start of the capture, and the run after every '@' in it.
    for (const run of authority.split('@')) {
      const lead = run.match(/^[a-z0-9._-]*/)?.[0] ?? '';
      if (candidates(lead, URL_LAST_OK).some(counts)) return true;
    }
  }
  if (PROSE_EXT.test(path) || isConfigFile(path)) {
    for (const m of line.matchAll(BARE_NAME)) {
      if (candidates(m[0].toLowerCase(), BARE_LAST_OK).some(counts)) return true;
    }
  }
  return false;
}

function shapeKinds(
  path: string,
  line: string,
  lists: Lists,
  opts: ScanOpts | undefined,
): Kind[] {
  const authorEmail = opts?.authorEmail;
  const out: Kind[] = [];
  if (lists.zones.some((m) => hasMatch(line, m.re) >= 0)) out.push('time-zone');
  // An address is found under vectors too.
  if (addressesAt(line).length > 0) out.push('ip-address');
  if (underVectors(path, lists)) {
    if (line.match(INVISIBLE) !== null) out.push('invisible');
    return out;
  }
  const allowedNames = [...HOME_ALLOWED, ...lists.homeNames.map((n) => n.toLowerCase())];
  for (const m of [...line.matchAll(HOME_PATH), ...line.matchAll(HOME_WHOLE)]) {
    if (!allowedNames.includes(m[1].toLowerCase())) {
      out.push('home-path');
      break;
    }
  }
  for (const m of line.matchAll(EMAIL)) {
    const domain = m[1].toLowerCase();
    if (m[0].toLowerCase() === 'noreply@anthropic.com') continue;
    if (authorEmail !== undefined && m[0].toLowerCase() === authorEmail.toLowerCase()) continue;
    if (EMAIL_ZONES.some((z) => domain === z || domain.endsWith('.' + z))) continue;
    if (EMAIL_TLDS.some((t) => domain.endsWith(t))) continue;
    out.push('email');
    break;
  }
  for (const m of line.matchAll(ACCOUNT_HOST)) {
    const label = m[1].toLowerCase();
    if (label === 'example' || label.startsWith('example-')) continue;
    out.push('account-host');
    break;
  }
  if (hostFound(path, line, lists)) out.push('host');
  const config = isConfigFile(path);
  if (
    ((config || opts?.message) && hasMatch(line, UUID) >= 0) ||
    (config && hasMatch(line, HEX_RUN) >= 0) ||
    (opts?.message && hasMatch(line, HEX_32) >= 0)
  ) {
    out.push('id-shape');
  }
  if (KEY_PATTERNS.some((re) => hasMatch(line, re) >= 0) || hasLongKeyRun(line)) out.push('key-shape');
  if (ATTRIBUTION.some((re) => line.match(re) !== null)) out.push('ai-attribution');
  if (line.match(INVISIBLE) !== null) out.push('invisible');
  return out;
}

const NAMED_ENTITIES: Record<string, string> = {
  commat: '@',
  period: '.',
  sol: '/',
  colon: ':',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function fromCodePoint(n: number, whole: string): string {
  if (!Number.isFinite(n) || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return whole;
  return String.fromCodePoint(n);
}

function blankControls(s: string): string {
  let out = '';
  for (const c of s) {
    const n = c.codePointAt(0) as number;
    const bad = n < 0x20 || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029;
    out += bad ? ' ' : c;
  }
  return out;
}

function decodeRound(s: string): string {
  const dec = (n: number, whole: string): string => {
    const r = fromCodePoint(n, whole);
    return r === whole ? whole : blankControls(r);
  };
  let t = s;
  t = t.replace(/&#0*([0-9]{1,7});?/g, (m, d: string) => dec(parseInt(d, 10), m));
  t = t.replace(/&#[xX]0*([0-9a-fA-F]{1,6});?/g, (m, h: string) => dec(parseInt(h, 16), m));
  t = t.replace(/&([a-z]+);/g, (m, name: string) => {
    const r = NAMED_ENTITIES[name];
    return r === undefined ? m : r;
  });
  // A surrogate pair: each half is braced or plain.
  t = t.replace(
    /\\u(?:\{0*([dD][89abAB][0-9a-fA-F]{2})\}|([dD][89abAB][0-9a-fA-F]{2}))\\u(?:\{0*([dD][c-fC-F][0-9a-fA-F]{2})\}|([dD][c-fC-F][0-9a-fA-F]{2}))/g,
    (m, hb: string | undefined, hp: string | undefined, lb: string | undefined, lp: string | undefined) =>
      dec(0x10000 + ((parseInt((hb ?? hp) as string, 16) - 0xd800) << 10) + (parseInt((lb ?? lp) as string, 16) - 0xdc00), m),
  );
  t = t.replace(/\\u([0-9a-fA-F]{4})/g, (m, h: string) => dec(parseInt(h, 16), m));
  t = t.replace(/\\u\{0*([0-9a-fA-F]{1,6})\}/g, (m, h: string) => dec(parseInt(h, 16), m));
  t = t.replace(/\\x([0-9a-fA-F]{2})/g, (m, h: string) => dec(parseInt(h, 16), m));
  t = t.replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => {
    try {
      return blankControls(decodeURIComponent(run));
    } catch {
      return blankControls(
        run.replace(/%([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))),
      );
    }
  });
  return t;
}

// Decoding is capped at the raw line's length and at three rounds, so a line can
// never grow and nested encodings are followed only a few levels deep.
export function decodeLine(line: string): string {
  let cur = line;
  for (let round = 0; round < 3; round++) {
    const next = decodeRound(cur).slice(0, line.length);
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

// message: every UUID and every run of 32 hex digits is an id-shape, and a private path is named.
type ScanOpts = { authorEmail?: string; message?: boolean };

export function scanText(
  path: string,
  text: string,
  lists: Lists,
  opts?: ScanOpts,
): Finding[] {
  const raw = scanForms(path, text, lists, opts);
  const decodedText = text.split('\n').map(decodeLine).join('\n');
  if (decodedText === text) return raw;
  const keys = new Set(raw.map((f) => `${f.line}:${f.kind}`));
  const out = [...raw];
  // Invisible findings from decoded text are dropped: the repository writes
  // those characters as escapes on purpose.
  for (const f of scanForms(path, decodedText, lists, opts)) {
    if (f.kind === 'invisible') continue;
    const key = `${f.line}:${f.kind}`;
    if (keys.has(key)) continue;
    keys.add(key);
    out.push({ ...f, decoded: true });
  }
  return out.sort(
    (a, b) => a.line - b.line || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0),
  );
}

// A message has no path: it is read as prose, and no vectors entry applies to it.
export function scanMessage(text: string, lists: Lists): Finding[] {
  return scanText('message.md', text, { ...lists, vectors: [] }, { message: true });
}

function scanForms(
  path: string,
  text: string,
  lists: Lists,
  opts?: ScanOpts,
): Finding[] {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (offset: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  const seen = new Set<string>();
  const found: Finding[] = [];
  const add = (line: number, kind: Kind): void => {
    const key = `${line}:${kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ path, line, kind });
  };

  // Raw form.
  const lines = text.split('\n');
  lines.forEach((raw, i) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    for (const [kind, matchers] of groups(lists)) {
      for (const m of matchers) if (hasMatch(line, m.re) >= 0) add(i + 1, kind);
    }
    for (const kind of shapeKinds(path, line, lists, opts)) add(i + 1, kind);
    if (opts?.message && namesPrivate(line, lists)) add(i + 1, 'unlisted-path');
  });

  // Joined form: literal joins removed, each kept character mapped to its original offset.
  for (const joinRe of [JOIN_PLAIN, JOIN]) {
    let joined = '';
    const joinedMap: number[] = [];
    let from = 0;
    const keep = (start: number, end: number): void => {
      for (let i = start; i < end; i++) {
        joined += text[i];
        joinedMap.push(i);
      }
    };
    for (const m of text.matchAll(joinRe)) {
      const at = m.index ?? 0;
      keep(from, at);
      from = at + m[0].length;
    }
    keep(from, text.length);
    const joinedLine = (index: number): number =>
      lineOf(index < joinedMap.length ? joinedMap[index] : text.length);
    for (const [kind, matchers] of groups(lists)) {
      for (const m of matchers) {
        for (const hit of joined.matchAll(m.re)) add(joinedLine(hit.index ?? 0), kind);
      }
    }
    // Addresses are the one shape also looked for across literals, through the plain joins.
    if (joinRe === JOIN_PLAIN) {
      for (const at of addressesAt(joined)) add(joinedLine(at), 'ip-address');
    }
  }

  // Folded forms: letters only (words and old names), and letters and digits (all five).
  const forms: [Folded, RegExp, boolean][] = [
    [fold(text, LETTER), LETTER, true],
    [fold(text, LETTER_OR_DIGIT), LETTER_OR_DIGIT, false],
  ];
  for (const [form, keep, lettersOnly] of forms) {
    for (const [kind, matchers, isName] of groups(lists)) {
      if (lettersOnly && !isName) continue;
      for (const m of matchers) {
        if (m.plain === null) {
          // A re: word or old name also runs, with the i flag, against the folded text.
          if (!isName) continue;
          for (const hit of form.text.matchAll(m.re)) {
            const at = hit.index ?? 0;
            if (at < form.map.length) add(lineOf(form.map[at]), kind);
          }
          continue;
        }
        const own = fold(m.plain, keep).text;
        if (own.length < MIN_LETTERS) continue;
        for (let at = form.text.indexOf(own); at >= 0; at = form.text.indexOf(own, at + 1)) {
          add(lineOf(form.map[at]), kind);
        }
      }
    }
  }

  return found.sort((a, b) => a.line - b.line || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_ALLOWED = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'pHYs',
  'sBIT',
  'bKGD',
]);

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
  return bytes.length >= prefix.length && prefix.every((b, i) => bytes[i] === b);
}

function pngSizeOk(type: string, size: number): boolean {
  switch (type) {
    case 'IHDR':
      return size === 13;
    case 'gAMA':
      return size === 4;
    case 'cHRM':
      return size === 32;
    case 'sRGB':
      return size === 1;
    case 'pHYs':
      return size === 9;
    case 'sBIT':
      return size >= 1 && size <= 4;
    case 'bKGD':
      return size >= 1 && size <= 6;
    case 'tRNS':
      return size >= 1 && size <= 256;
    case 'PLTE':
      return size >= 3 && size <= 768 && size % 3 === 0;
    case 'IEND':
      return size === 0;
    default:
      return true;
  }
}

function pngHasMetadata(bytes: Uint8Array): boolean {
  let pos = PNG_SIGNATURE.length;
  while (pos < bytes.length) {
    if (pos + 8 > bytes.length) return true;
    const size = ((bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3]) >>> 0;
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    if (pos + 12 + size > bytes.length) return true;
    if (!PNG_ALLOWED.has(type) || !pngSizeOk(type, size)) return true;
    if (type === 'IEND') return pos + 12 + size !== bytes.length;
    pos += 12 + size;
  }
  return true;
}

const JFIF = [0x4a, 0x46, 0x49, 0x46, 0];
const ADOBE = [0x41, 0x64, 0x6f, 0x62, 0x65];

function jpegHasMetadata(bytes: Uint8Array): boolean {
  let pos = 2;
  let sawFrame = false;
  let sawScan = false;
  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) return true;
    const marker = bytes[pos + 1];
    if (marker === undefined) return true;
    if (marker === 0xff) {
      pos += 1;
      continue;
    }
    if (marker === 0xd9) return !sawScan || pos + 2 !== bytes.length;
    if (marker >= 0xd0 && marker <= 0xd7) {
      pos += 2;
      continue;
    }
    const allowed =
      marker === 0xe0 ||
      marker === 0xee ||
      marker === 0xdb ||
      marker === 0xc4 ||
      marker === 0xdd ||
      marker === 0xda ||
      (marker >= 0xc0 && marker <= 0xcf);
    if (!allowed) return true;
    if (pos + 4 > bytes.length) return true;
    const size = (bytes[pos + 2] << 8) | bytes[pos + 3];
    if (size < 2 || pos + 2 + size > bytes.length) return true;
    const data = pos + 4;
    if (marker === 0xe0) {
      if (size !== 16 || !JFIF.every((b, i) => bytes[data + i] === b)) return true;
      if (bytes[data + 12] !== 0 || bytes[data + 13] !== 0) return true;
    }
    if (marker === 0xee && (size !== 14 || !ADOBE.every((b, i) => bytes[data + i] === b))) return true;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xcc) sawFrame = true;
    if (marker === 0xda) {
      if (!sawFrame || size !== 6 + 2 * bytes[data]) return true;
      sawScan = true;
    }
    pos += 2 + size;
    if (marker === 0xda) {
      // Entropy-coded data: FF 00 and the restart markers stay inside it.
      while (pos < bytes.length) {
        if (bytes[pos] !== 0xff) {
          pos += 1;
          continue;
        }
        const next = bytes[pos + 1];
        if (next === undefined) return true;
        if (next === 0 || (next >= 0xd0 && next <= 0xd7)) pos += 2;
        else if (next === 0xff) pos += 1;
        else break;
      }
    }
  }
  return true;
}

// Skips data sub-blocks up to the zero length. Gives -1 when they run off the end.
function skipSubBlocks(bytes: Uint8Array, from: number): number {
  let pos = from;
  while (pos < bytes.length) {
    const n = bytes[pos];
    pos += 1;
    if (n === 0) return pos;
    pos += n;
  }
  return -1;
}

const NETSCAPE = Array.from('NETSCAPE2.0').map((c) => c.charCodeAt(0));

function gifHasMetadata(bytes: Uint8Array): boolean {
  if (bytes.length < 13) return true;
  let pos = 13;
  if ((bytes[10] & 0x80) !== 0) pos += 3 * (2 << (bytes[10] & 7));
  while (pos < bytes.length) {
    const block = bytes[pos];
    if (block === 0x3b) return pos + 1 !== bytes.length;
    if (block === 0x2c) {
      if (pos + 10 > bytes.length) return true;
      const flags = bytes[pos + 9];
      pos += 10;
      if ((flags & 0x80) !== 0) pos += 3 * (2 << (flags & 7));
      pos = skipSubBlocks(bytes, pos + 1);
      if (pos < 0) return true;
    } else if (block === 0x21) {
      const label = bytes[pos + 1];
      if (label === 0xf9) {
        // One sub-block of 4 bytes, then the zero length.
        if (pos + 8 > bytes.length || bytes[pos + 2] !== 4 || bytes[pos + 7] !== 0) return true;
        pos += 8;
      } else if (label === 0xff) {
        // The 11-byte NETSCAPE2.0 name, one sub-block of 3 bytes, then the zero length.
        const first = pos + 3;
        const named = bytes[pos + 2] === 11 && NETSCAPE.every((b, i) => bytes[first + i] === b);
        if (!named || pos + 19 > bytes.length || bytes[pos + 14] !== 3 || bytes[pos + 18] !== 0) return true;
        pos += 19;
      } else {
        return true;
      }
    } else {
      return true;
    }
  }
  return true;
}

function isListedImage(path: string, lists: Lists): boolean {
  if (lists.pictures?.has(path)) return true;
  return lists.images.some((e) => (e.endsWith('/') ? path.startsWith(e) : path === e));
}

const SVG_METADATA = ['<metadata', 'metadata>', ':metadata', 'rdf:', 'sodipodi:', 'inkscape:'];
const PDF_HEADER = Array.from('%PDF-').map((c) => c.charCodeAt(0));

function hasPdfHeader(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, 1024) - PDF_HEADER.length;
  for (let i = 0; i <= end; i++) {
    if (PDF_HEADER.every((b, k) => bytes[i + k] === b)) return true;
  }
  return false;
}

export function scanFile(
  path: string,
  bytes: Uint8Array,
  mode: string,
  lists: Lists,
  opts?: { authorEmail?: string },
): Finding[] {
  const merged = new Map<string, Finding>();
  const put = (f: Finding): void => {
    const key = `${f.line}:${f.kind}`;
    if (!merged.has(key)) merged.set(key, f);
  };
  // The path is always scanned in full: vectors exempt a file's content, never its name.
  for (const f of scanText(path, path, { ...lists, vectors: [] }, opts)) {
    put(f.decoded ? { path, line: 0, kind: f.kind, decoded: true } : { path, line: 0, kind: f.kind });
  }
  if (path.match(/[\t\r\n]/) !== null) put({ path, line: 0, kind: 'invisible' });

  const listed = isListedImage(path, lists);
  if (mode === '120000' || mode === '160000') {
    put({ path, line: 0, kind: 'link' });
  } else if (hasPdfHeader(bytes)) {
    put({ path, line: 0, kind: 'binary' });
  } else {
    let text: string | null = null;
    if (!bytes.includes(0)) {
      try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        text = null;
      }
    }
    if (text !== null) {
      for (const f of scanText(path, text, lists, opts)) put(f);
      const lower = text.toLowerCase();
      const isSvg = path.toLowerCase().endsWith('.svg') || lower.includes('<svg');
      if (isSvg && !underVectors(path, lists) && SVG_METADATA.some((m) => lower.includes(m))) put({ path, line: 0, kind: 'image-metadata' });
    } else if (!listed) {
      put({ path, line: 0, kind: 'binary' });
    } else if (startsWith(bytes, PNG_SIGNATURE)) {
      if (pngHasMetadata(bytes)) put({ path, line: 0, kind: 'image-metadata' });
    } else if (startsWith(bytes, [0xff, 0xd8])) {
      if (jpegHasMetadata(bytes)) put({ path, line: 0, kind: 'image-metadata' });
    } else if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) {
      if (gifHasMetadata(bytes)) put({ path, line: 0, kind: 'image-metadata' });
    } else {
      put({ path, line: 0, kind: 'binary' });
    }
  }
  return [...merged.values()].sort(
    (a, b) => a.line - b.line || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0),
  );
}

export function scanListsIn(text: string, lists: Lists): Kind[] {
  const own: Kind[] = ['private-word', 'old-name', 'private-host', 'private-id', 'label'];
  return [...new Set(scanText('', text, lists).map((f) => f.kind))].filter((k) => own.includes(k)).sort();
}
