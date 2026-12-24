import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isPromise } from 'node:util/types';
import type { Display, HeavyEntry, Usage } from '../format/display.ts';
import type { Finding } from '../format/screen.ts';
import { prepareDisplayWrite, type PreparedWrite } from '../format/store-sql.ts';
import { folderWasNamed, loadAdapter, type NewsFile } from './registry.ts';
import { MAX_SHOWN, shownError, visibleLine } from './shown.ts';
import { spoolDir, writeSpool } from './spool.ts';

const twoPlaces = (n: number): number => Math.round(n * 100) / 100;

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
  return { usedPercent: twoPlaces(used), at: v['at'] };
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

// A promise is nothing an adapter may give. Its rejection is taken, so that it does not end the process.
function taken(v: unknown): unknown {
  // By the built-in then: the promise's own catch may be anything.
  if (isPromise(v)) Promise.prototype.then.call(v, undefined, () => {});
  return v;
}
const jsonOf = (v: unknown) => JSON.stringify(v, (_key, inner: unknown) => taken(inner)) as string | undefined;

// The text to write as news.json; null when what it would hold could not be read back.
function newsText(news: unknown): string | null {
  try {
    const text = jsonOf(news);
    return text !== undefined && isNews(JSON.parse(text)) ? text : null;
  } catch {
    return null;
  }
}

// How many entries of an adapter's notes are looked at.
const NOTES_LOOKED_AT = 1_000;

// What an adapter says beside its list is not trusted. It is read once, at once, and copied by a loop of our own: none
// of its methods is called and it is not walked past a fixed length. Only its texts are kept, each cut and made visible
// on one line; anything else counts as no note. `more`: the list was longer than what was looked at.
function notesOf(built: { notes?: unknown }): { lines: string[]; more: boolean } {
  const lines: string[] = [];
  try {
    const notes = taken(built.notes);
    if (!Array.isArray(notes)) return { lines, more: false };
    const length = notes.length;
    for (let i = 0; i < Math.min(length, NOTES_LOOKED_AT); i += 1) {
      const line = taken(notes[i]);
      if (typeof line !== 'string') continue;
      lines.push(visibleLine(line.length > MAX_SHOWN ? `${line.slice(0, MAX_SHOWN)} …` : line));
    }
    return { lines, more: length > NOTES_LOOKED_AT };
  } catch {
    return { lines: [], more: false };
  }
}

// The courier (number_fits in mac/courier/courier) takes less than the site at these three numbers. Said here, so that
// it is not first learnt from the courier's log. `push --file` and `push --example` do not go through the build.
function beyondCourier(d: Display): string[] {
  const out = d.items.flatMap((item, i) =>
    (['order', 'waiting'] as const).filter((k) => !(Number.isInteger(item[k]) && item[k] <= 9999)).map((k) => `items[${i}].${k}: must be a whole number from 0 to 9999`),
  );
  const used = d.usage?.allowance?.usedPercent ?? 0;
  if (used >= 1000) out.push('usage.allowance.usedPercent: must be below 1000');
  else if (twoPlaces(used) !== used) out.push('usage.allowance.usedPercent: must have at most two decimal places');
  return out;
}

// The courier (walk in mac/courier/courier) takes a list of so many places: each value, each list and each group of
// values is one, all but `format` and the list as a whole. The count here is the courier's.
const MAX_PLACES = 5_000;
const placesIn = (v: unknown): number => (typeof v !== 'object' || v === null ? 1 : Object.values(v).reduce((n: number, x) => n + placesIn(x), 1));

// Why a list has too many places, with what takes the most of them, so that it is known where to cut; else nothing. News is
// counted apart from the groups that hold it.
function tooManyPlaces(d: Display): string[] {
  const { format: _format, groups, ...rest } = d;
  const news = groups.map((g) => g.news);
  const parts = Object.entries(rest).map(([name, v]) => ({ name, places: placesIn(v), of: Array.isArray(v) ? v.length : null }));
  const ofNews = news.reduce((n, list) => n + placesIn(list), 0);
  parts.push({ name: 'groups', places: placesIn(groups) - ofNews, of: groups.length }, { name: 'news', places: ofNews, of: news.flat().length });
  const places = parts.reduce((n, p) => n + p.places, 0);
  if (places <= MAX_PLACES) return [];
  const most = parts.reduce((a, b) => (b.places > a.places ? b : a));
  return [`${places} places, and the script that sends from the Mac takes at most ${MAX_PLACES}. ${most.name} takes the most of them: ${most.places} places${most.of === null ? '' : ` for ${most.of} ${most.of === 1 ? 'entry' : 'entries'}`}`];
}

// The courier takes a list of so many entries, wherever it stands. Each longer one is named by its place.
const MAX_ENTRIES = 1_000;
function tooLongLists(v: unknown, path = ''): string[] {
  if (typeof v !== 'object' || v === null) return [];
  if (!Array.isArray(v)) return Object.entries(v).flatMap(([k, x]) => tooLongLists(x, path === '' ? k : `${path}.${k}`));
  const own = v.length > MAX_ENTRIES ? [`${path} has ${v.length} entries, and the script that sends from the Mac takes at most ${MAX_ENTRIES} in one list`] : [];
  return [...own, ...v.flatMap((x, i) => tooLongLists(x, `${path}[${i}]`))];
}

// Each text that begins with U+FEFF is named by its place, never its words. An answer to such an item is refused either
// way: the courier's reader drops the character, so the item is `changed`, and `push` keeps it, so the item is `barred`.
function invisibleStarts(v: unknown, path: string): string[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => invisibleStarts(x, `${path}[${i}]`));
  if (isObject(v)) return Object.entries(v).flatMap(([k, x]) => invisibleStarts(x, path === '' ? k : `${path}.${k}`));
  if (typeof v !== 'string' || !v.startsWith('\uFEFF')) return [];
  const answer = path.startsWith('items[') ? ' An answer to this item will be refused until that character is out of the record.' : '';
  return [`${path} begins with an invisible character (U+FEFF).${answer}`];
}

const NO_DISPLAY = "the adapter's build must return { display }, and not a promise; nothing was written";
const NOT_JSON = "the adapter's display holds a value that JSON cannot hold; nothing was written";

// The display as text, or why there is none.
function displayText(display: unknown, heavy: { heavy?: HeavyEntry[] }): { text: string } | { error: string } {
  if (display === undefined || isPromise(taken(display))) return { error: NO_DISPLAY };
  try {
    const text = jsonOf(heavy.heavy === undefined ? display : { ...(display as Display), ...heavy });
    return text === undefined ? { error: NO_DISPLAY } : { text };
  } catch {
    return { error: NOT_JSON };
  }
}

// Lines for the person who builds. They change nothing. notes: the build's own, which never hold a word of the list.
// said: the adapter's, which may, so they are for the Mac's own screen only, never for a log. saidMore: not all of the
// adapter's were looked at.
export type BuildNotes = { notes?: string[]; said?: string[]; saidMore?: true };
export const buildNotes = (from: BuildNotes): BuildNotes => ({
  ...(from.notes === undefined ? {} : { notes: from.notes }),
  ...(from.said === undefined ? {} : { said: from.said }),
  ...(from.saidMore === undefined ? {} : { saidMore: from.saidMore }),
});

// news: the text to write, or null when the adapter's news is not in the expected shape.
export type Built =
  | ({ prepared: Extract<PreparedWrite, { ok: true }>; news: string | null; dir: string } & BuildNotes)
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
  let said: ReturnType<typeof notesOf>;
  let written: ReturnType<typeof displayText>;
  let newNews: string | null;
  try {
    const heavy = await adapter.heavy({ repo: opts.repo, now: opts.now });
    entries = heavy.entries;
    built = adapter.build({ repo: opts.repo, now: opts.now, news: news as never, allowance, projectsDir: opts.projectsDir, leftOut: heavy.leaveOut });
    if (!isObject(built) || isPromise(taken(built))) return { error: NO_DISPLAY };
    // Before any await, so that the adapter's own code cannot change or reject them in between.
    said = notesOf(built);
    written = displayText(built.display, entries.length > 0 ? { heavy: entries } : {});
    // A build that gives no news keeps what was read.
    const theirNews = built.news;
    newNews = newsText(theirNews === undefined ? news : theirNews);
  } catch (e) {
    if (folderWasNamed()) return onScreen(e);
    if (!(e instanceof Error)) return { error: `could not read the project's records: ${shownError(e).kind}` };
    return { error: `could not read the project's records: ${(e as Error).name}` };
  }
  if ('error' in written) return { error: written.error };
  const prepared = await prepareDisplayWrite(written.text, opts.now.toISOString());
  if (!prepared.ok) {
    if (prepared.findings !== undefined) return { findings: prepared.findings, status: prepared.status };
    return { error: `display refused (${prepared.status}): ${prepared.error}`, status: prepared.status, reason: prepared.error };
  }
  const beyond = beyondCourier(prepared.display).join('; ');
  if (beyond !== '') return { error: `display refused (422): ${beyond}`, status: 422, reason: beyond };
  const sent = JSON.parse(prepared.json) as Display;
  const many = [...tooLongLists(sent), ...tooManyPlaces(sent)].join('; ');
  if (many !== '') return { error: `display refused (413): ${many}`, status: 413, reason: many };
  // The site keeps a list under its id. With another id than the folder's name the page would only stay empty.
  const { id } = prepared.display.project;
  if (folderWasNamed() && id !== opts.project) {
    return { error: `wideawake: the list's project id is "${id}" and its adapter's folder is adapters/${opts.project}; give both the same name` };
  }
  const notes = invisibleStarts(prepared.display, '');
  const theirs = said.lines.length === 0 ? {} : { said: said.lines, ...(said.more ? { saidMore: true as const } : {}) };
  return { prepared, news: newNews, dir, ...(notes.length === 0 ? {} : { notes }), ...theirs };
}

export async function runBuild(opts: {
  project: string;
  repo: string;
  now: Date;
  projectsDir: string;
}): Promise<({ sha256: string; path: string } & BuildNotes) | { findings: Finding[] } | { error: string; shown?: string }> {
  const built = await buildDisplay(opts);
  if ('findings' in built) return { findings: built.findings };
  if ('error' in built) return { error: built.error, ...(built.shown === undefined ? {} : { shown: built.shown }) };
  const { news } = built;
  if (news === null) return { error: "the adapter's news is not in the expected shape; nothing was written" };
  const path = join(built.dir, 'display.json');
  // News first: if it fails, display.json still agrees with the news it was built from.
  writeSpool(join(built.dir, 'news.json'), news);
  writeSpool(path, built.prepared.json);
  return { sha256: built.prepared.sha256, path, ...buildNotes(built) };
}
