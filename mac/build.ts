import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HeavyEntry, Usage } from '../format/display.ts';
import type { Finding } from '../format/screen.ts';
import { prepareDisplayWrite, type PreparedWrite } from '../format/store-sql.ts';
import { loadAdapter, type NewsFile } from './registry.ts';
import { spoolDir, writeAtomic } from './spool.ts';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function readJson(path: string): unknown {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

// An old figure is kept however old: the page says when it was taken. None for a bad file, percent or time, or a time ahead of now.
function readAllowance(path: string, now: Date): Usage['allowance'] {
  const v = readJson(path);
  if (!isObject(v) || typeof v['usedPercent'] !== 'number' || typeof v['at'] !== 'string') return null;
  const used = v['usedPercent'];
  const age = now.getTime() - Date.parse(v['at']);
  if (!(used >= 0 && used <= 100) || Number.isNaN(age) || age < 0) return null;
  return { usedPercent: used, at: v['at'] };
}

// A missing news.json is an empty history; one that exists must be whole, or the build stops.
function readNews(path: string): NewsFile | null {
  if (!existsSync(path)) return { snapshot: null, lines: [] };
  let v: unknown;
  try {
    v = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
  if (!isObject(v) || !('snapshot' in v) || !Array.isArray(v['lines'])) return null;
  const snap = v['snapshot'];
  if (snap !== null && !isObject(snap)) return null;
  const lineOk = (l: unknown): boolean =>
    isObject(l) && typeof l['group'] === 'string' && typeof l['day'] === 'string' && typeof l['text'] === 'string';
  if (!v['lines'].every(lineOk)) return null;
  return v as unknown as NewsFile;
}

export type Built =
  | { prepared: Extract<PreparedWrite, { ok: true }>; news: unknown; dir: string }
  | { findings: Finding[]; status: number }
  | { error: string; status?: number };

// Builds the display in memory through the adapter and the one write path. Writes nothing.
export async function buildDisplay(opts: { project: string; repo: string; now: Date; projectsDir: string }): Promise<Built> {
  const loading = loadAdapter(opts.project);
  if (loading === undefined) return { error: `unknown project: ${opts.project}` };
  const adapter = await loading;
  const dir = spoolDir(adapter.SPOOL);
  const news = readNews(join(dir, 'news.json'));
  if (news === null) return { error: 'news.json in the spool is damaged or not in the expected shape; fix or remove it, nothing was written' };
  const allowance = readAllowance(join(dir, 'allowance.json'), opts.now);
  let built: ReturnType<typeof adapter.build>;
  let entries: HeavyEntry[];
  try {
    const heavy = await adapter.heavy({ repo: opts.repo, now: opts.now });
    entries = heavy.entries;
    built = adapter.build({ repo: opts.repo, now: opts.now, news: news as never, allowance, projectsDir: opts.projectsDir, leftOut: heavy.leaveOut });
  } catch (e) {
    return { error: `could not read the project's records: ${(e as Error).name}` };
  }
  const display = entries.length > 0 ? { ...built.display, heavy: entries } : built.display;
  const prepared = await prepareDisplayWrite(JSON.stringify(display), opts.now.toISOString());
  if (!prepared.ok) {
    if (prepared.findings !== undefined) return { findings: prepared.findings, status: prepared.status };
    return { error: `display refused (${prepared.status}): ${prepared.error}`, status: prepared.status };
  }
  return { prepared, news: built.news, dir };
}

export async function runBuild(opts: {
  project: string;
  repo: string;
  now: Date;
  projectsDir: string;
}): Promise<{ sha256: string; path: string } | { findings: Finding[] } | { error: string }> {
  const built = await buildDisplay(opts);
  if ('findings' in built) return { findings: built.findings };
  if ('error' in built) return { error: built.error };
  const path = join(built.dir, 'display.json');
  // News first: if it fails, display.json still agrees with the news it was built from.
  writeAtomic(join(built.dir, 'news.json'), JSON.stringify(built.news));
  writeAtomic(path, built.prepared.json);
  return { sha256: built.prepared.sha256, path };
}
