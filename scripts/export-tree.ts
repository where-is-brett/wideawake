import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { Refusal, classify, pathKey } from './export-lists.ts';
import type { Lists } from './export-lists.ts';
import { scanFile, scanText } from './export-scan.ts';
import type { Finding } from './export-scan.ts';

// The shared git helper is plain JavaScript under core/, which this repository's type check must not read.
type HardGit = {
  (cwd: string, args: string[]): string;
  (cwd: string, args: string[], opts: { buffer: true }): Buffer;
};
export const hardGit = createRequire(import.meta.url)('../core/scripts/lib/version.mjs').hardGit as HardGit;

export type TreeFile = { path: string; mode: string; bytes: Uint8Array };

// A blob is read only for a path that is not private, or that is the source of a documents entry.
export function wantPath(lists: Lists): (p: string) => boolean {
  const sources = new Set(lists.documents.values());
  return (p) => classify(p, lists) !== 'private' || sources.has(p);
}

function safePath(p: string): boolean {
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..' && s.toLowerCase() !== '.git');
}

export function readTree(
  repo: string,
  rev: string,
  want?: (path: string) => boolean,
): { commit: string; files: TreeFile[] } {
  if (rev.startsWith('-')) throw new Refusal(`no commit at ${rev}`);
  let commit: string;
  try {
    commit = String(hardGit(repo, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])).trim();
  } catch {
    throw new Refusal(`no commit at ${rev}`);
  }
  if (commit === '') throw new Refusal(`no commit at ${rev}`);
  const listing = hardGit(repo, ['ls-tree', '-r', '-z', '--full-tree', commit], { buffer: true }) as Buffer;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const files: TreeFile[] = [];
  let start = 0;
  while (start < listing.length) {
    let end = listing.indexOf(0, start);
    if (end < 0) end = listing.length;
    const entry = listing.subarray(start, end);
    start = end + 1;
    if (entry.length === 0) continue;
    const tab = entry.indexOf(9);
    const [mode, , oid] = entry.subarray(0, tab).toString('latin1').split(' ');
    let p: string;
    try {
      p = decoder.decode(entry.subarray(tab + 1));
    } catch {
      throw new Refusal('a path in the tree is not UTF-8');
    }
    if (!safePath(p)) throw new Refusal('a path in the tree is not safe');
    const bytes =
      mode === '160000' || (want !== undefined && !want(p))
        ? new Uint8Array(0)
        : new Uint8Array(hardGit(repo, ['cat-file', 'blob', oid], { buffer: true }) as Buffer);
    files.push({ path: p, mode, bytes });
  }
  return { commit, files };
}

export function selectExport(files: TreeFile[], lists: Lists): { exported: TreeFile[]; findings: Finding[] } {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const exported = exportedPaths(
    files.map((f) => f.path),
    lists,
  ).map(({ path: p, from }) => {
    const src = byPath.get(from) as TreeFile;
    return { path: p, mode: src.mode, bytes: src.bytes };
  });
  const findings: Finding[] = files
    .filter((f) => classify(f.path, lists) === 'unlisted')
    .map((f) => ({ path: f.path, line: 0, kind: 'unlisted-path' as const }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  // Unlisted paths are reported first; an export with no files and nothing to report is refused.
  if (exported.length === 0 && findings.length === 0) throw new Refusal('the export would hold no files');
  return { exported, findings };
}

export function checkFiles(files: TreeFile[], lists: Lists, opts?: { authorEmail?: string }): Finding[] {
  return files.flatMap((f) => scanFile(f.path, f.bytes, f.mode, lists, opts));
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const CONTROL = /[\u{0}-\u{1F}\u{7F}-\u{9F}\u{AD}\u{200B}-\u{200F}\u{2028}\u{2029}\u{202A}-\u{202E}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{FEFF}\u{FE00}-\u{FE0F}\u{E0000}-\u{E007F}]/u;

const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

const ODD_SPACE = /(?! )\p{Zs}|[\p{Co}\p{Cn}]/u;

// A path is shown as itself only when it has no control or invisible character and the path scan finds nothing in it.
export function shown(p: string, lists: Lists): string {
  if (
    !p.startsWith('path-sha256:') &&
    !p.includes(': ') &&
    !ODD_SPACE.test(p) &&
    !CONTROL.test(p) &&
    !UNPRINTABLE.test(p) &&
    scanText(p, p, { ...lists, vectors: [] }).length === 0) return p;
  return `path-sha256:${createHash('sha256').update(p, 'utf8').digest('hex').slice(0, 12)}`;
}

export function formatFindings(findings: Finding[], lists: Lists): string {
  if (findings.length === 0) return 'no findings';
  const names = new Map<string, string>();
  for (const f of findings) if (!names.has(f.path)) names.set(f.path, shown(f.path, lists));
  const sorted = findings
    .map((f) => ({ f, name: names.get(f.path) as string }))
    .sort((a, b) => cmp(a.name, b.name) || a.f.line - b.f.line || cmp(a.f.kind, b.f.kind));
  const counts = new Map<string, number>();
  for (const { f } of sorted) counts.set(f.kind, (counts.get(f.kind) ?? 0) + 1);
  return [
    ...sorted.map(({ f, name }) => `${name}:${f.line}: ${f.kind}${f.decoded ? ' (decoded)' : ''}`),
    `findings: ${sorted.length}`,
    ...[...counts.keys()].sort(cmp).map((k) => `  ${k}: ${counts.get(k)}`),
  ].join('\n');
}

export function exportedPaths(tracked: string[], lists: Lists): { path: string; from: string }[] {
  const out: { path: string; from: string }[] = [];
  for (const p of tracked) {
    if (classify(p, lists) === 'allow') out.push({ path: p, from: p });
  }
  const known = new Set(tracked);
  for (const [dest, src] of lists.documents ?? new Map<string, string>()) {
    if (!known.has(src)) {
      throw new Refusal(`export lists: documents source ${src} is not a tracked file`);
    }
    out.push({ path: dest, from: src });
  }
  const seen = new Set<string>();
  for (const entry of out) {
    if (seen.has(entry.path)) throw new Refusal(`export lists: ${entry.path} would be written twice`);
    seen.add(entry.path);
  }
  const lowered = new Set<string>();
  for (const entry of out) {
    const low = pathKey(entry.path);
    if (lowered.has(low)) throw new Refusal('export lists: two exported paths differ only in case');
    lowered.add(low);
  }
  for (const low of lowered) {
    for (let at = low.indexOf('/'); at >= 0; at = low.indexOf('/', at + 1)) {
      if (lowered.has(low.slice(0, at))) throw new Refusal('export lists: a file and a folder share a name');
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
