import type { AnswerKey, Sha256 } from '../../format/contract.js';
import { readSettingsChecked } from './settings.ts';
import type { Settings } from './settings.ts';

export const PROJECT_ID_RE = /^[a-z0-9-]{1,20}$/;

const MAX_ENTRIES = 8;
const ENTRY_KEYS = new Set(['id', 'readers', 'macKeyId', 'answerKey']);

export interface ProjectEntry {
  id: string;
  readers: readonly string[];
  macKeyId: string | null;
  answerKey: AnswerKey | null;
}

export type SiteForm =
  | { form: 'single'; settings: Settings }
  | {
      form: 'list';
      /** `readSettingsChecked` of the env without `PROJECTS`: no project, mac or answers. */
      base: Settings;
      entries: readonly ProjectEntry[];
      /** Each project's settings: `readSettingsChecked` of the equivalent single-form env. */
      views: ReadonlyMap<string, Settings>;
    }
  | { form: 'off' };

type ListForm = Extract<SiteForm, { form: 'list' }>;

const OFF: SiteForm = { form: 'off' };

/** The single-form env a project is equivalent to. */
function singleEnvOf(rest: Record<string, unknown>, e: { id: string; macKeyId?: string; answerKey?: string }) {
  const env: Record<string, unknown> = { ...rest, PROJECT: e.id };
  if (e.macKeyId !== undefined) env.MAC_KEY_ID = e.macKeyId;
  if (e.answerKey !== undefined) env.ANSWER_KEY = e.answerKey;
  return env;
}

/**
 * Whether the token and key are well shaped, asked of `readSettingsChecked` itself with every switch it needs on, so
 * the shapes and the fingerprint check are never copied here. Returns the worked key, or null.
 */
async function probe(
  rest: Record<string, unknown>,
  e: { id: string; macKeyId?: string; answerKey?: string },
  sha256: Sha256,
): Promise<{ macOk: boolean; key: AnswerKey | null }> {
  const s = await readSettingsChecked(
    {
      ...singleEnvOf(rest, e),
      MAC_ROUTES: 'on',
      ACCESS_AUD_MAC: 'a'.repeat(64),
      ANSWERS: 'on',
      REGISTRATION: 'off',
      SITE_HOST: 'probe.example.test',
    },
    sha256,
  );
  return { macOk: s.mac !== null, key: s.answers?.key ?? null };
}

async function readEntry(
  raw: unknown,
  labels: ReadonlySet<string>,
  rest: Record<string, unknown>,
  sha256: Sha256,
): Promise<{ entry: ProjectEntry; macKeyId?: string; answerKey?: string } | null> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const e = raw as Record<string, unknown>;
  for (const k of Object.keys(e)) if (!ENTRY_KEYS.has(k)) return null;

  const id = e.id;
  if (typeof id !== 'string' || !PROJECT_ID_RE.test(id)) return null;

  const readers = e.readers;
  if (!Array.isArray(readers) || readers.length === 0) return null;
  const seen = new Set<string>();
  for (const r of readers) {
    if (typeof r !== 'string' || !labels.has(r) || seen.has(r)) return null;
    seen.add(r);
  }
  if (!seen.has('owner')) return null;

  // Absent means none; anything else must be a string that checks out.
  if (e.macKeyId !== undefined && typeof e.macKeyId !== 'string') return null;
  if (e.answerKey !== undefined && typeof e.answerKey !== 'string') return null;
  const given = { id, macKeyId: e.macKeyId, answerKey: e.answerKey };
  const { macOk, key } = await probe(rest, given, sha256);
  if (given.macKeyId !== undefined && !macOk) return null;
  if (given.answerKey !== undefined && key === null) return null;

  return {
    entry: { id, readers: [...readers] as string[], macKeyId: given.macKeyId ?? null, answerKey: key },
    ...given,
  };
}

export async function readSiteForm(env: Record<string, unknown>, sha256: Sha256): Promise<SiteForm> {
  if (env.PROJECTS === undefined) return { form: 'single', settings: await readSettingsChecked(env, sha256) };
  try {
    if (env.PROJECT !== undefined || env.MAC_KEY_ID !== undefined || env.ANSWER_KEY !== undefined) return OFF;
    if (typeof env.PROJECTS !== 'string') return OFF;
    const list: unknown = JSON.parse(env.PROJECTS);
    if (!Array.isArray(list) || list.length < 1 || list.length > MAX_ENTRIES) return OFF;

    const { PROJECTS: _projects, ...rest } = env;
    const base = await readSettingsChecked(rest, sha256);
    if (base.core === null) return OFF;
    const labels = new Set(base.core.readers.map((r) => r.label));

    const entries: ProjectEntry[] = [];
    const views = new Map<string, Settings>();
    const tokens = new Set<string>();
    for (const raw of list) {
      const read = await readEntry(raw, labels, rest, sha256);
      if (read === null || views.has(read.entry.id)) return OFF;
      if (read.macKeyId !== undefined) {
        if (tokens.has(read.macKeyId)) return OFF;
        tokens.add(read.macKeyId);
      }
      entries.push(read.entry);
      const view = await readSettingsChecked(singleEnvOf(rest, { id: read.entry.id, ...read }), sha256);
      // The id must be one the single form takes as a project: a shape it refuses leaves the view with none.
      if (view.project !== read.entry.id) return OFF;
      views.set(read.entry.id, view);
    }
    return { form: 'list', base, entries, views };
  } catch {
    return OFF;
  }
}

export function viewOf(form: ListForm, id: string): Settings | null {
  const view = form.views.get(id);
  return view === undefined ? null : { ...view };
}

export function unknownView(form: ListForm): Settings {
  return { ...form.base };
}
