import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Finding = { path: string; line: number; word: string };

// The private words are not kept here: they come from adapters/*/names.txt and from one file outside the tree.
function wordsInFile(file: string): string[] {
  const out: string[] = [];
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    const line = raw.replace(/\r$/, '').trim();
    if (line === '' || line.startsWith('#')) continue;
    out.push(line.toLowerCase());
  }
  return out;
}

export function loadPrivateWords(root: string, env: NodeJS.ProcessEnv, home: string): { words: string[]; from: string[] } {
  const words: string[] = [];
  const from: string[] = [];
  const take = (file: string) => {
    from.push(file);
    words.push(...wordsInFile(file));
  };
  const adaptersDir = join(root, 'adapters');
  if (existsSync(adaptersDir)) {
    const entries = readdirSync(adaptersDir, { withFileTypes: true });
    for (const d of entries) {
      if (d.isSymbolicLink()) throw new Error(`${join(adaptersDir, d.name)} is a link, not a folder`);
    }
    for (const d of entries.filter((e) => e.isDirectory()).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const file = join(adaptersDir, d.name, 'names.txt');
      if (!existsSync(file)) continue;
      if (!lstatSync(file).isFile()) throw new Error(`${file} is not a plain file`);
      take(file);
    }
  }
  if (env.WIDEAWAKE_PRIVATE_WORDS) {
    if (!existsSync(env.WIDEAWAKE_PRIVATE_WORDS)) throw new Error('WIDEAWAKE_PRIVATE_WORDS names a file that does not exist');
    take(env.WIDEAWAKE_PRIVATE_WORDS);
  } else {
    const inHome = join(home, '.wideawake', 'private-words');
    if (existsSync(inHome)) take(inHome);
  }
  return { words, from };
}

const WORDS = new Set(['stream', 'streams', 'brief', 'briefs', 'turn', 'turns', 'trailer', 'trailers']);
const ALLOWED_IDENTIFIERS = /\b(?:ReadableStream|WritableStream|TransformStream)\b|(?<![A-Za-z0-9_-])(?:stream-json|stream_event|end_turn|text\/event-stream)(?![A-Za-z0-9_-])/g;

function wordsOf(line: string): string[] {
  return line
    .replace(ALLOWED_IDENTIFIERS, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z]+/)
    .filter(Boolean);
}
const SKIPPED_PREFIXES = ['adapters/', 'docs/', 'node_modules/', 'shadow/'];
const SKIPPED_FILES = ['CLAUDE.md', 'NOTICE', 'package-lock.json', 'scripts/no-project-names.ts', 'scripts/no-project-names.test.ts'];

// The installer's one line with the published address holds the owner's name: that file, that whole line.
const PAGE_FILE = 'core/install/wideawake-installer';
const PAGE_LINE = /^PAGE=https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

function isSkipped(path: string): boolean {
  return SKIPPED_FILES.includes(path) || SKIPPED_PREFIXES.some((p) => path.startsWith(p));
}

export function findProjectNames(files: { path: string; text: string }[], words?: string[]): Finding[] {
  if (words === undefined) {
    words = loadPrivateWords(fileURLToPath(new URL('..', import.meta.url)), process.env, homedir()).words;
  }
  const findings: Finding[] = [];
  const escaped = [...new Set(words.map((w) => w.toLowerCase()).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const substrings = escaped.length > 0 ? new RegExp(escaped.join('|'), 'gi') : null;
  for (const { path, text } of files) {
    if (isSkipped(path)) continue;
    text.split('\n').forEach((lineText, i) => {
      if (path === PAGE_FILE && PAGE_LINE.test(lineText)) return;
      if (substrings) {
        for (const m of lineText.matchAll(substrings)) {
          findings.push({ path, line: i + 1, word: m[0].toLowerCase() });
        }
      }
      if (path.startsWith('core/') || path.startsWith('examples/')) return;
      for (const w of wordsOf(lineText)) {
        if (WORDS.has(w.toLowerCase())) findings.push({ path, line: i + 1, word: w.toLowerCase() });
      }
    });
  }
  return findings;
}

if (import.meta.main) {
  const paths = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' })
    .split('\n')
    .filter((p) => p && existsSync(p));
  const files = paths.map((path) => ({ path, text: readFileSync(path, 'utf8') }));
  let words: string[];
  try {
    ({ words } = loadPrivateWords(process.cwd(), process.env, homedir()));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }
  if (words.length === 0) console.log('no private word list: names were not checked');
  const findings = findProjectNames(files, words);
  for (const f of findings) console.log(`${f.path}:${f.line}: ${f.word}`);
  process.exit(findings.length > 0 ? 1 : 0);
}
