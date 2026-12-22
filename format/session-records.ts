import { closeSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';

// The one reader of this Mac's session records: chunked lines, the four token counts, the model label.
// Shared by the Tokens build and the usage ledger; neither keeps a parser of its own.

export const MODELS: [string, string][] = [['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku'], ['fable', 'Fable']];

export class Unreadable extends Error {}
export const isMissing = (e: unknown): boolean => (e as { code?: string }).code === 'ENOENT';

export function listDir(dir: string): { name: string; dir: boolean }[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .map((d) => ({ name: d.name, dir: d.isDirectory() }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch (e) {
    if (isMissing(e)) return [];
    throw new Unreadable();
  }
}

export function jsonlFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of listDir(dir)) {
    const p = join(dir, e.name);
    if (e.dir) out.push(...jsonlFiles(p));
    else if (e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

// Calls fn for each line, reading the file in chunks rather than whole.
export function eachLine(file: string, fn: (line: string) => void): void {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch (e) {
    if (isMissing(e)) return;
    throw new Unreadable();
  }
  try {
    const buf = Buffer.alloc(65536);
    let rest = Buffer.alloc(0);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      rest = Buffer.concat([rest, buf.subarray(0, n)]);
      let nl: number;
      while ((nl = rest.indexOf(10)) >= 0) {
        fn(rest.subarray(0, nl).toString('utf8'));
        rest = rest.subarray(nl + 1);
      }
    }
    if (rest.length > 0) fn(rest.toString('utf8'));
  } catch (e) {
    if (e instanceof Unreadable) throw e;
    throw new Unreadable();
  } finally {
    closeSync(fd);
  }
}

export function modelLabel(model: unknown): string {
  const m = typeof model === 'string' ? model.toLowerCase() : '';
  return MODELS.find(([k]) => m.includes(k))?.[1] ?? 'Other';
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
export type Counts = { input: number; cachedRead: number; cacheWrite: number; output: number };

export function countsOf(usage: Record<string, unknown>): Counts {
  const from = (o: Record<string, unknown>): Counts => ({
    input: count(o.input_tokens),
    cachedRead: count(o.cache_read_input_tokens),
    cacheWrite: count(o.cache_creation_input_tokens),
    output: count(o.output_tokens),
  });
  const its = usage.iterations;
  if (Array.isArray(its) && its.length > 0) {
    const sum: Counts = { input: 0, cachedRead: 0, cacheWrite: 0, output: 0 };
    for (const it of its) {
      if (typeof it !== 'object' || it === null) continue;
      const c = from(it as Record<string, unknown>);
      sum.input += c.input;
      sum.cachedRead += c.cachedRead;
      sum.cacheWrite += c.cacheWrite;
      sum.output += c.output;
    }
    return sum;
  }
  return from(usage);
}

