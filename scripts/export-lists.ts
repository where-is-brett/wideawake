import fs from 'node:fs';
import path from 'node:path';

export type Matcher = { plain: string | null; re: RegExp };

export type Lists = {
  allow: string[];
  private: string[];
  words: Matcher[];
  oldNames: Matcher[];
  hosts: Matcher[];
  ids: Matcher[];
  labels: Matcher[];
  zones: Matcher[];
  homeNames: string[];
  vectors: string[];
  images: string[];
  documents: Map<string, string>;
  // Path to the SHA-256 of the one picture allowed there. Each path also counts as in images.
  pictures: Map<string, string>;
  // Path to the SHA-256 of a file that has been read as it is. It allows nothing and lists no image.
  read: Map<string, string>;
};

export class Refusal extends Error {}

const REQUIRED = ['allow', 'private', 'words', 'oldNames', 'hosts', 'ids', 'labels'];
const NON_EMPTY = ['allow', 'words', 'oldNames'];
const OPTIONAL = ['homeNames', 'vectors', 'images', 'documents', 'pictures', 'read'];
const SHA256 = /^[0-9a-f]{64}$/;
const ZONE_SHAPE = /^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+){1,2}$/;

function zoneMatchers(obj: Record<string, unknown>): Matcher[] {
  const value = obj.zones;
  if (value === undefined) {
    throw new Refusal(
      'export lists: zones is missing: add "zones": ["Area/City"] naming the time zones to flag, or "zones": "none"',
    );
  }
  if (value === 'none') return [];
  if (typeof value === 'string') throw new Refusal('export lists: zones must be a list of zone names or the string "none"');
  if (!Array.isArray(value)) throw new Refusal('export lists: zones must be a list of zone names or the string "none"');
  if (value.length === 0) throw new Refusal('export lists: zones is empty: name the zones to flag, or use "none"');
  const entries = stringList(obj, 'zones');
  return entries.map((entry) => {
    if (entry.startsWith('re:')) throw new Refusal('export lists: zones has an entry that is not plain');
    if (!ZONE_SHAPE.test(entry)) throw new Refusal('export lists: zones has an entry that is not shaped like Area/City');
    const body = entry
      .split('/')
      .map((part) => escapeRegex(part))
      .join('(?:\\\\{0,2}/|\\\\{1,2})');
    return {
      plain: entry.toLowerCase(),
      re: new RegExp(`(?<![A-Za-z0-9_])${body}(?![A-Za-z0-9_+-])`, 'gi'),
    };
  });
}

export function listsPath(argv: string[], env: NodeJS.ProcessEnv): string {
  const needsFile = new Refusal('--lists needs a file: nothing was checked');
  if (argv.some((a) => a.startsWith('--lists='))) throw needsFile;
  const at = argv.indexOf('--lists');
  if (at >= 0 && argv.indexOf('--lists', at + 1) >= 0) throw new Refusal('--lists given twice: nothing was checked');
  if (at >= 0) {
    const value = argv[at + 1];
    if (value === undefined || value === '') throw needsFile;
    return value;
  }
  if (env.WIDEAWAKE_EXPORT_LISTS) return env.WIDEAWAKE_EXPORT_LISTS;
  if (!env.HOME) throw new Refusal('no HOME and no --lists: nothing was checked');
  return path.join(env.HOME, '.wideawake', 'export-lists.json');
}

function checkPath(key: string, entry: string): void {
  const segments = (entry.endsWith('/') ? entry.slice(0, -1) : entry).split('/');
  const bad =
    entry.startsWith('/') ||
    entry.startsWith('re:') ||
    /[\\*?[\]{}]/.test(entry) ||
    segments.some((s) => s === '' || s === '.' || s === '..' || s !== s.trim()) ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(entry) ||
    entry !== entry.trim();
  if (bad) throw new Refusal(`export lists: ${key} has an entry that is not a plain repo-relative path`);
}

const HIDDEN_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]/u;
function hasLoneSurrogate(s: string): boolean {
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    if (ch.length === 1 && code >= 0xd800 && code <= 0xdfff) return true;
  }
  return false;
}
const HIDDEN = { test: (s: string): boolean => hasLoneSurrogate(s) || HIDDEN_RE.test(s) };
const HIDDEN_PATH = /(?! )\p{Zs}|[\p{Co}\p{Cn}]/u;

// One key for every path comparison: compatibility-normalised, lower-cased, final sigma made plain.
export function pathKey(p: string): string {
  return p.normalize('NFKC').toLowerCase().replaceAll(String.fromCodePoint(0x3c2), String.fromCodePoint(0x3c3));
}
const PATH_KEYS = ['allow', 'private', 'vectors', 'images'];

function stringList(obj: Record<string, unknown>, key: string): string[] {
  const value = obj[key];
  if (!Array.isArray(value)) throw new Refusal(`export lists: ${key} must be a list of strings`);
  for (const entry of value) {
    if (typeof entry !== 'string') throw new Refusal(`export lists: ${key} has an entry that is not a string`);
    if (entry === '') throw new Refusal(`export lists: ${key} has an empty entry`);
    if (entry !== entry.trim()) throw new Refusal(`export lists: ${key} has an entry with leading or trailing whitespace`);
    if (HIDDEN.test(entry) || (PATH_KEYS.includes(key) && HIDDEN_PATH.test(entry))) {
      throw new Refusal(`export lists: ${key} holds a hidden character`);
    }
  }
  return value as string[];
}

export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchers(key: string, entries: string[]): Matcher[] {
  return entries.map((entry) => {
    if (entry.startsWith('re:')) {
      let re: RegExp;
      try {
        re = new RegExp(entry.slice(3), 'gi');
      } catch {
        throw new Refusal(`export lists: ${key} has a re: entry that does not compile`);
      }
      if (new RegExp(entry.slice(3), 'i').test('')) {
        throw new Refusal(`export lists: ${key} has a re: entry that matches the empty string`);
      }
      return { plain: null, re };
    }
    return { plain: entry.toLowerCase(), re: new RegExp(escapeRegex(entry), 'gi') };
  });
}

function entryMatches(entry: string, p: string): boolean {
  return entry.endsWith('/') ? p.startsWith(entry) : p === entry;
}

// A private entry without a trailing slash also covers the folder of that name.
function privateMatches(entry: string, p: string): boolean {
  return entryMatches(entry, p) || (!entry.endsWith('/') && p.startsWith(`${entry}/`));
}

// The decoded keys of the top-level object, or of the object under one of them, read from the
// raw text of valid JSON: parsing keeps only the last of two equal keys.
function rawKeys(text: string, under?: string): string[] {
  const keys: string[] = [];
  let top: string | undefined;
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      let next = end + 1;
      while (next < text.length && /\s/.test(text[next])) next++;
      if (text[next] === ':' && depth <= 2) {
        const key = JSON.parse(text.slice(i, end + 1)) as string;
        if (depth === 1) top = key;
        if (under === undefined ? depth === 1 : depth === 2 && top === under) keys.push(key);
      }
      i = end + 1;
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    i++;
  }
  return keys;
}

function insideRepo(file: string, repoRoot: string): boolean {
  let rootStat: fs.Stats;
  try {
    rootStat = fs.statSync(repoRoot);
  } catch {
    throw new Refusal(`no repository at ${repoRoot}: nothing was checked`);
  }
  try {
    let dir = path.dirname(fs.realpathSync(file));
    for (;;) {
      const s = fs.statSync(dir);
      if (s.dev === rootStat.dev && s.ino === rootStat.ino) return true;
      const parent = path.dirname(dir);
      if (parent === dir) return false;
      dir = parent;
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new Refusal(`cannot check where the export lists are: ${message}: nothing was checked`);
  }
}

// An optional key that holds an object from a path to the SHA-256 of the file there.
function hashed(
  obj: Record<string, unknown>,
  text: string,
  name: 'pictures' | 'read',
  lists: Record<string, string[]>,
  published?: Map<string, string>,
): Map<string, string> {
  const out = new Map<string, string>();
  const value = obj[name];
  if (value === undefined) return out;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Refusal(`export lists: ${name} must be an object of path to SHA-256`);
  }
  const seen = new Set<string>();
  for (const p of rawKeys(text, name)) {
    if (seen.has(pathKey(p))) throw new Refusal(`export lists: ${name} has a path given twice`);
    seen.add(pathKey(p));
  }
  for (const [p, hash] of Object.entries(value)) {
    if (p === '') throw new Refusal(`export lists: ${name} has an empty entry`);
    if (HIDDEN.test(p) || HIDDEN_PATH.test(p)) throw new Refusal(`export lists: ${name} holds a hidden character`);
    checkPath(name, p);
    if (p.endsWith('/')) throw new Refusal(`export lists: ${name} has an entry ending in a slash`);
    if (!published?.has(p) && classify(p, { allow: lists.allow, private: lists.private }) === 'private') {
      throw new Refusal(`export lists: ${name} has a path that is also private`);
    }
    if (typeof hash !== 'string' || !SHA256.test(hash)) {
      throw new Refusal(`export lists: ${name} has an entry whose value is not 64 lower-case hex digits`);
    }
    out.set(p, hash);
  }
  return out;
}

export function loadLists(file: string, repoRoot: string): Lists {
  if (!fs.existsSync(file)) throw new Refusal(`no export lists at ${file}: nothing was checked`);
  if (insideRepo(file, repoRoot)) throw new Refusal('the export lists are inside the repository; keep them outside it');
  let parsed: unknown;
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
    parsed = JSON.parse(text);
  } catch {
    throw new Refusal(`export lists at ${file} are not valid JSON: nothing was checked`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Refusal(`export lists at ${file} are not a JSON object: nothing was checked`);
  }
  const obj = parsed as Record<string, unknown>;
  const seenKeys = new Set<string>();
  for (const key of rawKeys(text)) {
    if (seenKeys.has(key)) throw new Refusal(`export lists: ${key} is given twice`);
    seenKeys.add(key);
  }
  for (const key of Object.keys(obj)) {
    if (key !== 'zones' && !REQUIRED.includes(key) && !OPTIONAL.includes(key)) throw new Refusal(`export lists: unknown key ${key}`);
  }
  for (const key of REQUIRED) {
    if (obj[key] === undefined) throw new Refusal(`export lists: ${key} is missing`);
  }
  const zones = zoneMatchers(obj);
  const lists: Record<string, string[]> = {};
  for (const key of [...REQUIRED, 'homeNames', 'vectors', 'images']) {
    lists[key] = obj[key] === undefined ? [] : stringList(obj, key);
  }
  for (const key of ['allow', 'private', 'vectors', 'images']) {
    for (const entry of lists[key]) checkPath(key, entry);
  }
  for (const key of NON_EMPTY) {
    if (lists[key].length === 0) throw new Refusal(`export lists: ${key} is empty`);
  }
  for (const entry of lists.allow) {
    const bare = (e: string): string => (e.endsWith('/') ? e.slice(0, -1) : e);
    if (lists.private.some((q) => bare(q) === bare(entry))) throw new Refusal(`export lists: ${entry} is in both allow and private`);
  }
  const documents = new Map<string, string>();
  if (obj.documents !== undefined) {
    const doc = obj.documents;
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
      throw new Refusal('export lists: documents must be an object of destination to source');
    }
    for (const [dest, src] of Object.entries(doc)) {
      if (dest === '' || typeof src !== 'string' || src === '') {
        throw new Refusal('export lists: documents has an empty or non-string entry');
      }
      for (const part of [dest, src]) {
        if (HIDDEN.test(part) || HIDDEN_PATH.test(part)) throw new Refusal('export lists: documents holds a hidden character');
      }
      checkPath('documents', dest);
      checkPath('documents', src);
      if (dest.endsWith('/') || src.endsWith('/')) {
        throw new Refusal('export lists: documents has an entry ending in a slash');
      }
      if (dest.split('/').some((s) => pathKey(s) === '.git')) {
        throw new Refusal(`export lists: documents destination ${dest} is inside .git`);
      }
      if (lists.private.some((entry) => entry.endsWith('/') && pathKey(dest).startsWith(pathKey(entry)))) {
        throw new Refusal(`export lists: documents destination ${dest} is inside a private folder`);
      }
      const low = pathKey(dest);
      if (lists.allow.some((entry) => {
        const e = pathKey(entry);
        return entryMatches(e, low) || e === `${low}/` || e.startsWith(`${low}/`);
      })) {
        throw new Refusal(`export lists: documents destination ${dest} is also exported by allow`);
      }
      documents.set(dest, src);
    }
  }
  const pictures = hashed(obj, text, 'pictures', lists);
  // A file made from a private one can be public under a private name: it may be read.
  const read = hashed(obj, text, 'read', lists, documents);
  return {
    allow: lists.allow,
    private: lists.private,
    words: matchers('words', lists.words),
    oldNames: matchers('oldNames', lists.oldNames),
    hosts: matchers('hosts', lists.hosts),
    ids: matchers('ids', lists.ids),
    labels: matchers('labels', lists.labels),
    zones,
    homeNames: lists.homeNames,
    vectors: lists.vectors,
    images: lists.images,
    documents,
    pictures,
    read,
  };
}

export function classify(p: string, lists: Pick<Lists, 'allow' | 'private'>): 'allow' | 'private' | 'unlisted' {
  let best: 'allow' | 'private' | 'unlisted' = 'unlisted';
  let bestLength = -1;
  for (const [kind, entries] of [['allow', lists.allow], ['private', lists.private]] as const) {
    for (const entry of entries) {
      const length = pathKey(entry).length;
      if (entryMatches(entry, p) && length > bestLength) {
        best = kind;
        bestLength = length;
      }
    }
  }
  // A private entry also matches when both sides are lower-cased; the longest match still wins.
  const low = pathKey(p);
  for (const entry of lists.private) {
    const key = pathKey(entry);
    if (privateMatches(key, low) && key.length >= bestLength) {
      best = 'private';
      bestLength = key.length;
    }
  }
  return best;
}
