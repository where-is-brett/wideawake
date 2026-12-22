import { lstatSync, readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ACTION_ID_RE, MAX_LIFETIME_MS } from '../format/display.ts';
import type { Display, HeavyEntry, Usage } from '../format/display.ts';

export interface NewsFile { snapshot: unknown; lines: { group: string; day: string; text: string }[] }
export interface HeavyAction {
  id: string;
  kind: 'decision' | 'run';
  title: string;
  params: string[];
  lifetimeMs: number;
  runner: string | null;
  target: string | null;
}
export interface AdapterModule {
  SPOOL: string;
  defaultRepo: string;
  MARKER_FOLDERS: string[];
  build: (input: { repo: string; now: Date; news: never; allowance: Usage['allowance']; projectsDir: string; leftOut?: Set<string> }) => { display: Display; news: unknown };
  HEAVY_ACTIONS: HeavyAction[];
  heavy: (input: { repo: string; now: Date }) => Promise<{ entries: HeavyEntry[]; leaveOut: Set<string> }>;
  heavyOn: () => boolean;
  heavyGroup: (action: string, params: Record<string, string>) => string | null;
  heavyText: (action: string, params: Record<string, string>, repo: string) => Promise<string[] | null>;
  heavyPins: (repo: string, from: string) => Promise<{ hostname: string; spki: string; project: string } | null>;
  timeZone: string;
  BARRED_TARGETS?: string[];
}

const NEVER_TARGETS = ['access', 'dns', 'zone', 'dashboard', 'wideawake', 'courier', 'wake', 'launchd', 'keychain'];

// The problems with a list of declared heavy actions; empty when they are fine.
export function checkHeavyActions(actions: HeavyAction[], extra: string[] = []): string[] {
  const barred = [...NEVER_TARGETS, ...extra.map((w) => w.toLowerCase())];
  const problems: string[] = [];
  for (const a of actions) {
    if (!ACTION_ID_RE.test(a.id)) problems.push(`${a.id}: the id is not a valid action id`);
    if (!(a.lifetimeMs <= MAX_LIFETIME_MS)) problems.push(`${a.id}: the lifetime is over the limit`);
    if (a.kind === 'decision') {
      if (a.runner !== null || a.target !== null) problems.push(`${a.id}: a decision has no runner and no target`);
    } else {
      if (a.target === null) problems.push(`${a.id}: a run needs a target`);
      else {
        const t = a.target.toLowerCase();
        const hit = barred.find((w) => w !== '' && t.includes(w));
        if (hit !== undefined) problems.push(`${a.id}: the target holds the barred word ${hit}`);
      }
    }
  }
  return problems;
}

const NAME_RE = /^[a-z0-9-]+$/;

// The folder the adapters live in, read on every call: WIDEAWAKE_ADAPTERS when set (absolute), else this repository's adapters folder.
export function adaptersRoot(): string {
  const set = process.env['WIDEAWAKE_ADAPTERS'];
  if (set === undefined) return join(import.meta.dirname, '..', 'adapters');
  if (set === '' || !isAbsolute(set)) throw new Error('WIDEAWAKE_ADAPTERS must be an absolute folder');
  return set;
}

const isPlain = (path: string, want: 'dir' | 'file'): boolean => {
  try {
    const s = lstatSync(path);
    return want === 'dir' ? s.isDirectory() : s.isFile();
  } catch {
    return false;
  }
};

// The adapters present: sorted names of real folders (not links) with a plain index.ts.
export function projects(): string[] {
  const root = adaptersRoot();
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  return names.filter((n) => NAME_RE.test(n) && isPlain(join(root, n), 'dir') && isPlain(join(root, n, 'index.ts'), 'file')).sort();
}

// A file inside one adapter's folder, for a project the registry lists.
export const adapterFile = (project: string, rel: string): string => join(adaptersRoot(), project, rel);

async function importAdapter(project: string): Promise<AdapterModule> {
  const mod = (await import(/* @vite-ignore */ pathToFileURL(adapterFile(project, 'index.ts')).href)) as Partial<AdapterModule>;
  if (typeof mod.build !== 'function') throw new Error(`adapter ${project} has no build`);
  if (typeof mod.timeZone !== 'string') throw new Error(`adapter ${project} has no time zone`);
  return mod as AdapterModule;
}

export const loadAdapter = (project: string): Promise<AdapterModule> | undefined => (projects().includes(project) ? importAdapter(project) : undefined);
