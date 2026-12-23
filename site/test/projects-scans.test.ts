import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SITE = join(import.meta.dirname, '..');
const SRC = join(SITE, 'src');
const APP = join(SITE, 'public', 'app');

/** Every file under a folder with the extension, as a path relative to the folder and its text. */
function filesOf(dir: string, ext: string): { file: string; text: string }[] {
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.endsWith(ext) && statSync(join(dir, f)).isFile())
    .sort()
    .map((file) => ({ file, text: readFileSync(join(dir, file), 'utf8') }));
}

const src = (): { file: string; text: string }[] => {
  const files = filesOf(SRC, '.ts');
  expect(files.length).toBeGreaterThan(10);
  return files;
};
const count = (text: string, needle: string): number => text.split(needle).length - 1;

describe('where the stores are made', () => {
  it('storeFor is called only by the step and the timer', () => {
    const found = src()
      .map((f) => ({ file: f.file, n: count(f.text, 'storeFor(') }))
      .filter((f) => f.n > 0);
    // The request's step calls it once; bound.ts defines it; the daily timer (index.ts) uses the raw stores' forgets.
    expect(found).toEqual([
      { file: 'bound.ts', n: 1 },
      { file: 'routes.ts', n: 1 },
    ]);
    expect(src().find((f) => f.file === 'bound.ts')!.text).toContain('export function storeFor(');
    expect(src().find((f) => f.file === 'index.ts')!.text).not.toContain('storeFor');
  });

  it('raw stores are opened only in bound.ts and index.ts', () => {
    // A definition is not an opening: each store's own file defines the maker that bound.ts and index.ts call.
    const defined = /function\s+(d1Store|d1AnswerStore|heavyStore|reverifier|liveStore)\(/g;
    const opened = /\b(d1Store|d1AnswerStore|heavyStore|reverifier|liveStore)\(/;
    // From any relative path to pulse.ts (`./pulse.ts`, `../pulse.ts`), aliased or not.
    const imported = /import\s*(?:type\s*)?\{[^}]*\b(bump|markSeen|readSeq)\b[^}]*\}\s*from\s*['"](?:\.\.?\/)+pulse\.ts['"]/;
    // A maker brought in under any name, wherever it is imported from.
    const importedMaker = /import\s*(?:type\s*)?\{[^}]*\b(d1Store|d1AnswerStore|heavyStore|reverifier|liveStore)\b[^}]*\}\s*from/;
    const bad: string[] = [];
    for (const f of src()) {
      if (f.file === 'bound.ts' || f.file === 'index.ts') continue;
      if (opened.test(f.text.replace(defined, 'function '))) bad.push(`${f.file}: opens a raw store`);
      if (importedMaker.test(f.text)) bad.push(`${f.file}: imports a raw store maker`);
      if (imported.test(f.text)) bad.push(`${f.file}: imports a raw pulse call`);
    }
    expect(bad).toEqual([]);
    // The scan sees what it should: the two files that may do these things do.
    const bound = src().find((f) => f.file === 'bound.ts')!.text;
    expect(bound).toMatch(opened);
    expect(bound).toMatch(imported);
    expect(src().find((f) => f.file === 'index.ts')!.text).toMatch(opened);
  });
});

// The site's tables, as a statement names them after FROM, INTO, UPDATE or JOIN.
const TABLES = [
  'display_chunk', 'display_current', 'message', 'chat', 'hold', 'visit',
  'issued', 'sessions', 'switches', 'answers', 'answer_receipts', 'pending_key',
  'pulse', 'heavy_items', 'heavy_approvals', 'heavy_receipts', 'paused', 'live_message', 'live_card', 'releases',
];
const NAMES_TABLE = new RegExp(`\\b(?:FROM|INTO|UPDATE|JOIN)\\s+(?:${TABLES.join('|')})\\b`);

/**
 * The SQL of a file: each string literal, with the literals joined by `+` taken as one statement. A template literal
 * keeps its `${...}` text. Comments are skipped.
 */
function statementsOf(text: string): string[] {
  const out: string[] = [];
  let i = 0;
  let chain: string | null = null;
  const flush = (): void => {
    if (chain !== null) out.push(chain);
    chain = null;
  };
  const skipSpace = (from: number): number => {
    let j = from;
    for (;;) {
      while (j < text.length && /\s/.test(text[j]!)) j++;
      if (text.startsWith('//', j)) j = text.indexOf('\n', j) < 0 ? text.length : text.indexOf('\n', j);
      else if (text.startsWith('/*', j)) j = text.indexOf('*/', j) < 0 ? text.length : text.indexOf('*/', j) + 2;
      else return j;
    }
  };
  // Reads the literal starting at `at`; gives its text and where it ends.
  const literal = (at: number): { value: string; end: number } => {
    const q = text[at]!;
    let j = at + 1;
    let value = '';
    while (j < text.length && text[j] !== q) {
      if (text[j] === '\\') {
        value += text[j]! + (text[j + 1] ?? '');
        j += 2;
      } else if (q === '`' && text.startsWith('${', j)) {
        let depth = 1;
        let k = j + 2;
        while (k < text.length && depth > 0) {
          if (text[k] === '{') depth++;
          else if (text[k] === '}') depth--;
          k++;
        }
        value += text.slice(j, k);
        j = k;
      } else {
        value += text[j];
        j++;
      }
    }
    return { value, end: j + 1 };
  };
  while (i < text.length) {
    const c = text[i]!;
    if (text.startsWith('//', i) || text.startsWith('/*', i)) {
      i = skipSpace(i);
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const lit = literal(i);
      chain = (chain ?? '') + lit.value;
      i = lit.end;
      const next = skipSpace(i);
      if (text[next] === '+') {
        const after = skipSpace(next + 1);
        if (text[after] === "'" || text[after] === '"' || text[after] === '`') {
          i = after;
          continue;
        }
      }
      flush();
      continue;
    }
    i++;
  }
  flush();
  return out;
}

const squeeze = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The functions of a file that build a piece of a statement, and name `project` in it: `${name(...)}` carries the project. */
function projectFragments(text: string): Set<string> {
  const names = new Set<string>();
  for (const m of text.matchAll(/^function (\w+)\([^)]*\): string \{\n([\s\S]*?)\n\}/gm)) {
    if (m[2]!.includes('.project = ?')) names.add(m[1]!);
  }
  return names;
}

/** Whether a statement names `project`, itself or through one of the file's fragment builders. */
function namesProject(sql: string, fragments: Set<string>): boolean {
  // `project` as a filter (`project = ?`, `project IS ?`, `project IN (...)`) or as a column an insert names; the bare word is not enough.
  if (/\bproject\s*(=|IS\b|IN\b)/.test(sql) || /^INSERT\b[^(]*\([^)]*\bproject\b/i.test(sql)) return true;
  return [...sql.matchAll(/\$\{(\w+)\(/g)].some((m) => fragments.has(m[1]!));
}

/**
 * The statements that name a table and leave out `project`, each with why. Every other statement names `project`.
 * A new one in this list is a wall opened by hand: it needs a reason a reviewer accepts.
 */
const WITHOUT_PROJECT: { file: string; sql: string; reason: string; /** How many times the file writes it; one when left out. */ n?: number }[] = [
  // The forgets: the daily timer's own, over every project's rows. The bound store leaves them out.
  { file: 'store.ts', sql: "SELECT COUNT(*) AS n FROM chat WHERE settled_at IS NOT NULL AND settled_at < ?${skip('')}", reason: 'forget: the settled chats older than the cut, of every project, kept chains and skipped projects excepted' },
  { file: 'store.ts', sql: "DELETE FROM chat WHERE settled_at IS NOT NULL AND settled_at < ?${skip('')}", reason: 'forget: the same settled chats, kept chains and skipped projects excepted' },
  { file: 'answers-store.ts', sql: 'SELECT COUNT(*) AS n FROM issued WHERE issued_at < ?', reason: 'forgetIssued: the old issued ids, of every project' },
  { file: 'answers-store.ts', sql: 'DELETE FROM issued WHERE issued_at < ?', reason: 'forgetIssued: the same issued ids' },
  { file: 'answers-store.ts', sql: 'SELECT COUNT(*) AS n FROM sessions WHERE started_at IS NULL AND begun_at < ?', reason: 'forgetBegun: sessions begun and never started, of every project' },
  { file: 'answers-store.ts', sql: 'SELECT COUNT(*) AS n FROM switches WHERE used_at IS NULL AND from_at < ? AND to_mode NOT IN ${WAIT_MODES_SQL}', reason: 'forgetBegun: switches begun and never used, of every project' },
  { file: 'answers-store.ts', sql: 'DELETE FROM sessions WHERE started_at IS NULL AND begun_at < ?', reason: 'forgetBegun: the same sessions' },
  { file: 'answers-store.ts', sql: 'DELETE FROM switches WHERE used_at IS NULL AND from_at < ? AND to_mode NOT IN ${WAIT_MODES_SQL}', reason: 'forgetBegun: the same switches' },
  // Keyed by an id alone below the store: the bound store checks the id is its project's first (bound.ts `owns`).
  { file: 'answers-store.ts', sql: 'SELECT * FROM sessions WHERE id = ?', reason: 'startSession: the bound store pre-checks the session is its project\'s' },
  { file: 'answers-store.ts', sql: 'UPDATE sessions SET ${assign} WHERE id = ? AND started_at IS NULL AND ended_at IS NULL', reason: 'startSession: the same, before the write' },
  { file: 'answers-store.ts', sql: 'SELECT 1 AS ok FROM sessions WHERE id IS ? AND ${check} AND ended_at IS NULL', reason: 'startSession: the read-back of the write above' },
  { file: 'answers-store.ts', sql: 'SELECT * FROM switches WHERE id = ?', n: 3, reason: 'useSwitch and useWait: the bound store pre-checks the switch is its project\'s' },
  { file: 'answers-store.ts', sql: 'UPDATE switches SET used_at = ?, authenticator_data = ?, client_data_json = ?, signature = ? WHERE id = ? AND used_at IS NULL', reason: 'useSwitch: the same, before the write' },
  { file: 'answers-store.ts', sql: 'UPDATE switches SET used_at = ${WAIT_STAMP}, authenticator_data = ?, client_data_json = ?, signature = ? WHERE id = ? AND to_mode IN ${WAIT_MODES_SQL} AND device_key IS NULL AND used_at IS NULL AND ${BUSY_GUARD}', reason: 'useWait: the same, before the write' },
  { file: 'answers-store.ts', sql: 'SELECT 1 AS x FROM answers WHERE id = ?', n: 2, reason: 'keep: the bound store pre-checks the answer id is its project\'s' },
  { file: 'answers-store.ts', sql: 'UPDATE issued SET used_at = ? WHERE answer = ? AND used_at IS NULL', reason: 'keep: the same, before the write' },
];

describe('the statements', () => {
  it('statements that do not name project are the listed ones', () => {
    const files = ['store.ts', 'answers-store.ts', 'heavy-store.ts', 'pulse.ts', 'live-store.ts'];
    const without: { file: string; sql: string }[] = [];
    let named = 0;
    for (const file of files) {
      const text = readFileSync(join(SRC, file), 'utf8');
      const fragments = projectFragments(text);
      for (const raw of statementsOf(text)) {
        const sql = squeeze(raw);
        if (!NAMES_TABLE.test(sql)) continue;
        named++;
        if (!namesProject(sql, fragments)) without.push({ file, sql });
      }
    }
    // The scan reads a good many statements, and the list is exactly what it finds that leaves `project` out
    // (a statement written twice, as the three reads of a switch by id are, is listed once).
    expect(named).toBeGreaterThan(60);
    // Counted per text: a second copy of a listed statement is a new statement.
    const counted = (rows: { file: string; sql: string; n?: number }[]): string[] =>
      rows.flatMap((s) => Array.from({ length: s.n ?? 1 }, () => `${s.file}: ${s.sql}`)).sort();
    expect(counted(without)).toEqual(counted(WITHOUT_PROJECT));
    for (const s of WITHOUT_PROJECT) expect(s.reason.length, s.sql).toBeGreaterThan(10);
  });
});

describe('the page', () => {
  it('nothing in the page sets markup', () => {
    // Every file in the folder, whatever its kind.
    const files = filesOf(APP, '');
    expect(files.length).toBeGreaterThan(10);
    const bad = files.filter((f) => /innerHTML|outerHTML|insertAdjacentHTML/.test(f.text)).map((f) => f.file);
    expect(bad).toEqual([]);
  });
});
