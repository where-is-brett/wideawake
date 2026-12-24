// The names rule, shared by the core's tests. The core keeps only the generic machine paths; each project's own
// particulars live in its adapter folder, in adapters/<dir>/names.txt, one literal per line.
// Each generic literal is built from pieces so this file does not match its own scan.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const GENERIC_LITERALS = [
  '/Us' + 'ers/',
  '/Lib' + 'rary/',
  '/usr/lo' + 'cal/',
  '/opt/home' + 'brew/',
  '/private/' + 'var/',
];

/** @param {unknown} e */
const codeOf = (e) => (e && typeof e === 'object' && 'code' in e ? /** @type {{ code?: unknown }} */ (e).code : undefined);
/** @param {unknown} e */
const messageOf = (e) => (e instanceof Error ? e.message : String(e));

/** @param {string} root @returns {string[]} */
export function loadNameLiterals(root) {
  const adaptersDir = path.join(root, 'adapters');
  let entries;
  try {
    entries = fs.readdirSync(adaptersDir, { withFileTypes: true });
  } catch (e) {
    if (codeOf(e) === 'ENOENT') return [];
    throw e;
  }
  for (const d of entries) {
    if (d.isSymbolicLink()) throw new Error(`${path.join(adaptersDir, d.name)} is a link, not a folder`);
  }
  const dirs = entries.filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const out = [];
  for (const dir of dirs) {
    const file = path.join(adaptersDir, dir, 'names.txt');
    let st;
    try {
      st = fs.lstatSync(file);
    } catch (e) {
      if (codeOf(e) === 'ENOENT') continue;
      throw new Error(`cannot read ${file}: ${messageOf(e)}`);
    }
    if (!st.isFile()) throw new Error(`${file} is not a plain file`);
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
    } catch (e) {
      throw new Error(`cannot read ${file}: ${messageOf(e)}`);
    }
    for (const raw of text.split('\n')) {
      const line = raw.replace(/\r$/, '').trim();
      if (line === '' || line.startsWith('#')) continue;
      out.push(line);
    }
  }
  return out;
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export const NAME_LITERALS = [...GENERIC_LITERALS, ...loadNameLiterals(REPO_ROOT)];
const NAME_PATTERN = new RegExp(NAME_LITERALS.map((s) => s.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&')).join('|'), 'i');

// The system form's fixed install root and its parent: a product's fixed install root, not a machine detail.
// Written whole, so a rename moves the root and this exemption together.
// The root passes only as itself or followed by /; the parent only as a whole path, followed by the end, a quote
// or white space. Case is exact. Everything else in the ban stands.
export const SYSTEM_ROOT_LITERALS = Object.freeze(['/usr/local/lib/wideawake', '/usr/local/lib']);
const esc = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
const ROOT_ALLOWED = new RegExp(`${esc(SYSTEM_ROOT_LITERALS[0])}(?=\\/|$|[^A-Za-z0-9._@+-])`, 'g');
const PARENT_ALLOWED = new RegExp(`${esc(SYSTEM_ROOT_LITERALS[1])}(?=$|['"\\s])`, 'g');

// The command line tools' folder: Apple's fixed place, the same on every Mac, not a detail of one. It passes only
// as that whole path or followed by /: before it the start, a quote, white space or =, after it /, the end, a
// quote or white space. Case is exact.
const TOOLS_ALLOWED = new RegExp(`(?<=^|['"\`\\s=])${esc('/Library/Developer/CommandLineTools')}(?=\\/|$|['"\`\\s])`, 'g');

// The installer's one line with the published address, which holds the owner's name: that file, that whole
// line, and nothing after it.
const PAGE_FILE = 'core/install/wideawake-installer';
const PAGE_LINE = /^PAGE=https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/** @param {string} path @param {string} text @returns {string[]} */
export function findNames(path, text) {
  /** @type {string[]} */
  const bad = [];
  text.split('\n').forEach((line, i) => {
    if (path === PAGE_FILE && PAGE_LINE.test(line)) return;
    const rest = line.replace(ROOT_ALLOWED, '#').replace(PARENT_ALLOWED, '#').replace(TOOLS_ALLOWED, '#');
    if (NAME_PATTERN.test(rest)) bad.push(`${path}:${i + 1}`);
  });
  return bad;
}
