import { readFileSync } from 'node:fs';

export const PERMISSIVE: readonly string[] = [
  'MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD', 'CC0-1.0', 'Unlicense', 'Zlib', 'BlueOak-1.0.0',
];
export type Verdict = 'permissive' | 'not permissive' | 'unknown';
export type Row = { name: string; version: string; licence: string | null; dev: boolean; verdict: Verdict };

const PERMISSIVE_LOWER = new Set(PERMISSIVE.map((id) => id.toLowerCase()));

// Parses an SPDX expression into true (permissive) or false (not); null when it does not parse.
function evaluate(expression: string): boolean | null {
  const tokens = expression.match(/\(|\)|[^\s()]+/g) ?? [];
  let pos = 0;
  const isWord = (t: string | undefined, w: string) => t !== undefined && t.toUpperCase() === w;

  function atom(): boolean | null {
    const t = tokens[pos];
    if (t === undefined || t === ')' || isWord(t, 'AND') || isWord(t, 'OR') || isWord(t, 'WITH')) return null;
    if (t === '(') {
      pos++;
      const inner = or();
      if (inner === null || tokens[pos] !== ')') return null;
      pos++;
      return inner;
    }
    pos++;
    const id = t.endsWith('+') ? t.slice(0, -1) : t;
    if (isWord(tokens[pos], 'WITH')) {
      pos++;
      const exception = tokens[pos];
      if (exception === undefined || exception === '(' || exception === ')') return null;
      pos++;
    }
    return PERMISSIVE_LOWER.has(id.toLowerCase());
  }

  function and(): boolean | null {
    let result = atom();
    if (result === null) return null;
    while (isWord(tokens[pos], 'AND')) {
      pos++;
      const next = atom();
      if (next === null) return null;
      result = result && next;
    }
    return result;
  }

  function or(): boolean | null {
    let result = and();
    if (result === null) return null;
    while (isWord(tokens[pos], 'OR')) {
      pos++;
      const next = and();
      if (next === null) return null;
      result = result || next;
    }
    return result;
  }

  const value = or();
  return pos === tokens.length ? value : null;
}

export function judge(expression: string | null | undefined): Verdict {
  if (typeof expression !== 'string' || expression.trim() === '') return 'unknown';
  const value = evaluate(expression);
  if (value === null) return 'unknown';
  return value ? 'permissive' : 'not permissive';
}

export function readLock(text: string): Row[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('lock file is not JSON');
  }
  const packages = (data as { packages?: unknown } | null)?.packages;
  if (typeof packages !== 'object' || packages === null || Array.isArray(packages)) {
    throw new Error('lock file has no packages object');
  }
  const seen = new Map<string, Row>();
  for (const [key, raw] of Object.entries(packages as Record<string, unknown>)) {
    if (key === '') continue;
    const entry = (raw ?? {}) as Record<string, unknown>;
    const marker = 'node_modules/';
    const at = key.lastIndexOf(marker);
    const fromKey = at >= 0 ? key.slice(at + marker.length) : key;
    const name = typeof entry.name === 'string' && entry.name !== '' ? entry.name : fromKey;
    const version = typeof entry.version === 'string' ? entry.version : '';
    const id = `${name}@${version}`;
    if (seen.has(id)) continue;
    const licence = typeof entry.license === 'string' ? entry.license : null;
    seen.set(id, {
      name,
      version,
      licence,
      dev: entry.dev === true || entry.devOptional === true,
      verdict: judge(licence),
    });
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...seen.values()].sort((a, b) => cmp(a.name, b.name) || cmp(a.version, b.version));
}

export function report(rows: Row[]): string {
  const count = (v: Verdict) => rows.filter((r) => r.verdict === v).length;
  const lines = [
    `${rows.length} packages: ${count('permissive')} permissive, ${count('not permissive')} not permissive, ${count('unknown')} unknown.`,
    '',
    '| Licence | Packages |',
    '| --- | --- |',
  ];
  const counts = new Map<string, number>();
  for (const r of rows) {
    const text = r.licence ?? '(none)';
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const [text, n] of ordered) lines.push(`| ${text} | ${n} |`);
  const bad = rows.filter((r) => r.verdict !== 'permissive');
  if (bad.length > 0) {
    lines.push('', '| Package | Version | Licence | Dev only | Verdict |', '| --- | --- | --- | --- | --- |');
    for (const r of bad) {
      lines.push(`| ${r.name} | ${r.version} | ${r.licence ?? '(none)'} | ${r.dev ? 'yes' : 'no'} | ${r.verdict} |`);
    }
  }
  return lines.join('\n') + '\n';
}

if (import.meta.main) {
  let rows: Row[];
  try {
    rows = readLock(readFileSync(process.argv[2] ?? 'package-lock.json', 'utf8'));
  } catch (e) {
    process.stderr.write(`licences: ${(e as Error).message.split('\n')[0]}\n`);
    process.exit(2);
  }
  process.stdout.write(report(rows));
  process.exit(rows.every((r) => r.verdict === 'permissive') ? 0 : 1);
}
