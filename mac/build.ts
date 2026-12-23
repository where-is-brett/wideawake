import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HeavyEntry, Usage } from '../format/display.ts';
import type { Finding } from '../format/screen.ts';
import { prepareDisplayWrite, type PreparedWrite } from '../format/store-sql.ts';
import { folderWasNamed, loadAdapter, type NewsFile } from './registry.ts';
import { shownError } from './shown.ts';
import { spoolDir, writeSpool } from './spool.ts';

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
  return isNews(v) ? v : null;
}

// The one shape of news.json, for what is read and for what is about to be written.
function isNews(v: unknown): v is NewsFile {
  if (!isObject(v) || !('snapshot' in v) || !Array.isArray(v['lines'])) return false;
  const snap = v['snapshot'];
  if (snap !== null && !isObject(snap)) return false;
  return v['lines'].every(
    (l) => isObject(l) && typeof l['group'] === 'string' && typeof l['day'] === 'string' && typeof l['text'] === 'string',
  );
}

// The text to write as news.json; null when what it would hold could not be read back.
function newsText(news: unknown): string | null {
  try {
    const text = JSON.stringify(news) as string | undefined;
    return text !== undefined && isNews(JSON.parse(text)) ? text : null;
  } catch {
    return null;
  }
}

export type Built =
  | { prepared: Extract<PreparedWrite, { ok: true }>; news: unknown; dir: string }
  | { findings: Finding[]; status: number }
  // reason: why the list was refused. shown: lines for the Mac's own screen only, never for a log or for what is pushed.
  | { error: string; status?: number; reason?: string; shown?: string };

// The installed command shows what an adapter's error says to who typed the command; this repository's own command does
// not, since a job keeps its last line in a log.
function onScreen(e: unknown): { error: string; shown: string } {
  const { kind, says } = shownError(e);
  return { error: `could not read the project's records: ${kind}`, shown: says };
}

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
    if (folderWasNamed()) return onScreen(e);
    return { error: `could not read the project's records: ${(e as Error).name}` };
  }
  const display = entries.length > 0 ? { ...built.display, heavy: entries } : built.display;
  const prepared = await prepareDisplayWrite(JSON.stringify(display), opts.now.toISOString());
  if (!prepared.ok) {
    if (prepared.findings !== undefined) return { findings: prepared.findings, status: prepared.status };
    return { error: `display refused (${prepared.status}): ${prepared.error}`, status: prepared.status, reason: prepared.error };
  }
  // The site keeps a list under its id. With another id than the folder's name the page would only stay empty.
  const { id } = prepared.display.project;
  if (folderWasNamed() && id !== opts.project) {
    return { error: `wideawake: the list's project id is "${id}" and its adapter's folder is adapters/${opts.project}; give both the same name` };
  }
  // A build that gives no news keeps what was read.
  return { prepared, news: built.news === undefined ? news : built.news, dir };
}

export async function runBuild(opts: {
  project: string;
  repo: string;
  now: Date;
  projectsDir: string;
}): Promise<{ sha256: string; path: string } | { findings: Finding[] } | { error: string; shown?: string }> {
  const built = await buildDisplay(opts);
  if ('findings' in built) return { findings: built.findings };
  if ('error' in built) return { error: built.error, ...(built.shown === undefined ? {} : { shown: built.shown }) };
  const news = newsText(built.news);
  if (news === null) return { error: "the adapter's news is not in the expected shape; nothing was written" };
  const path = join(built.dir, 'display.json');
  // News first: if it fails, display.json still agrees with the news it was built from.
  writeSpool(join(built.dir, 'news.json'), news);
  writeSpool(path, built.prepared.json);
  return { sha256: built.prepared.sha256, path };
}
