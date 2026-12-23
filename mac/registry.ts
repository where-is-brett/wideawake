import { lstatSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ACTION_ID_RE, MAX_LIFETIME_MS } from '../format/display.ts';
import type { Display, HeavyEntry, Usage } from '../format/display.ts';
import type { CertificateRecords } from './certificates.ts';
import { Refused, shownError, visibleLine } from './shown.ts';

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
export interface BuildInput { repo: string; now: Date; news: NewsFile; allowance: Usage['allowance']; projectsDir: string; leftOut?: Set<string> }
export interface BuildOutput {
  display: Display;
  news?: NewsFile;
  // Lines for the person who runs the build, about what the list could not show; never in the list, never in a log.
  notes?: string[];
}
// What a project's adapter exports: only the time zone and the build must be there.
export interface Adapter {
  timeZone: string;
  // A method on purpose: the snapshot in the news is a project's own shape, so its build may name a narrower type than
  // unknown. The heavy functions are properties, whose parameters are checked strictly.
  build(input: BuildInput): BuildOutput;
  SPOOL?: string;
  defaultRepo?: string;
  MARKER_FOLDERS?: string[];
  // No program reads this when an adapter loads. A project holds it with
  // checkHeavyActions(HEAVY_ACTIONS, BARRED_TARGETS) in a test of its own.
  BARRED_TARGETS?: string[];
  // heavyOn, HEAVY_ACTIONS, heavyGroup, heavyText and heavyPins go together with heavy: without one of those five
  // nothing is approved.
  HEAVY_ACTIONS?: HeavyAction[];
  heavyOn?: () => boolean;
  heavy?: (input: { repo: string; now: Date }) => Promise<{ entries: HeavyEntry[]; leaveOut: Set<string> }>;
  heavyGroup?: (action: string, params: Record<string, string>) => string | null;
  heavyText?: (action: string, params: Record<string, string>, repo: string) => Promise<string[] | null>;
  heavyPins?: (repo: string, from: string, host?: string, project?: string) => Promise<{ hostname: string; spki: string; project: string } | null>; // an error named ShallowRepository says the repository is a shallow clone
  certificates?: (input: { repo: string; hostname: string; project: string }) => CertificateRecords | null; // as `main` stands now; throws when `main` cannot be read
  // How this project's questions are read, for the answers command. An own answers file comes first.
  answers?: AnswersPart;
}
// A question as it stands at a commit, for the answers command. `place`: what else must be the same; not signed.
export interface AnswerEntry { item: string; fields: { name: string; text: string }[]; place?: string }
// Nothing that `hasBarred` bars may stand in the words, joiners and variation selectors included, or the whole run stops.
export interface AnswerWords { answer: string; before: string[] } // the record's words, and lines above the signed ones
// Its functions are called on the part. What one throws is never printed.
// Entries and words are plain objects with exactly these keys; `place` is left out when there is none.
export interface AnswersPart {
  entryAt(input: { repo: string; commit: string; item: string }): AnswerEntry | null; // null: does not wait there; throws when it cannot be read
  wordsFor?(input: { repo: string; commit: string; answer: { item: string; text: string; day: string } }): AnswerWords | 'unread' | null; // null: read, and they do not fit
  recorded?(input: { repo: string; commit: string; answer: { item: string; text: string; day: string }; entry: AnswerEntry }): boolean; // the record at the commit holds this question and these words
  restsOn?(input: { repo: string; parent: string; commit: string; items: string[] }): string[]; // other changes that rest on these answers' words
  ready?(input: { repo: string }): string | null; // a line when this project cannot answer now; printed made visible, code 1
}
export interface AnswersIO { spool: string; project?: { id: string; repo: string; host: string | null }; out: (s: string) => void; err: (s: string) => void }
export type AnswersCommand = (args: string[], io: AnswersIO) => Promise<number>;

// The parts the loader fills in when an adapter leaves them out.
type Filled = 'SPOOL' | 'MARKER_FOLDERS' | 'HEAVY_ACTIONS' | 'heavyOn' | 'heavy' | 'heavyGroup' | 'heavyText' | 'heavyPins';
// The adapter as loaded: those parts are there; the others, defaultRepo among them, are only what the adapter has.
export type AdapterModule = Omit<Adapter, 'build'> &
  Required<Pick<Adapter, Filled>> & {
    // Looser than Adapter's: an adapter may give news whose type is not known.
    build: (input: { repo: string; now: Date; news: never; allowance: Usage['allowance']; projectsDir: string; leftOut?: Set<string> }) => { display: Display; news: unknown; notes?: unknown };
  };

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

// The project's folder: this repository until the installed command names the folder it is run in.
let named: string | undefined;
export const projectFolder = (): string => named ?? join(import.meta.dirname, '..');
// True only for the installed command, so that what this repository prints stays as it was.
export const folderWasNamed = (): boolean => named !== undefined;
export function useProjectFolder(dir: string): void {
  if (!isAbsolute(dir)) throw new Error('the project folder must be an absolute folder');
  named = dir;
}

// The folder the adapters live in, read on every call: WIDEAWAKE_ADAPTERS when set (absolute), else the project's adapters folder.
export function adaptersRoot(): string {
  const set = process.env['WIDEAWAKE_ADAPTERS'];
  if (set === undefined) return join(projectFolder(), 'adapters');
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

// Only a part that is undefined counts as left out; any other value is passed on as it is.
const or = <T>(part: T | undefined, fallback: T): T => (part === undefined ? fallback : part);

// Loads a file of an adapter's folder. When such a file throws something that is no error, newer versions of Node 26
// write lines of their own to standard error, even though the throw is caught here; they do not when one of the modules
// loaded together awaits something. So the installed command loads the file through a small module that does. Every
// export but `default` comes through, and no part of an adapter is a default export.
export function importOf(project: string, rel: string): Promise<unknown> {
  const file = pathToFileURL(adapterFile(project, rel)).href;
  if (!folderWasNamed()) return import(/* @vite-ignore */ file);
  const through = `export * from ${JSON.stringify(file)}; await 0;`;
  return import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(through)}`);
}

async function importAdapter(project: string): Promise<AdapterModule> {
  const mod = (await importOf(project, 'index.ts')) as Partial<AdapterModule>;
  if (typeof mod.build !== 'function') throw new Error(`adapter ${project} has no build`);
  if (typeof mod.timeZone !== 'string') throw new Error(`adapter ${project} has no time zone`);
  // Every other export is kept. No default approves anything.
  return {
    ...(mod as AdapterModule),
    SPOOL: or(mod.SPOOL, join(homedir(), 'wideawake', project, 'spool')),
    MARKER_FOLDERS: or(mod.MARKER_FOLDERS, []),
    HEAVY_ACTIONS: or(mod.HEAVY_ACTIONS, []),
    heavyOn: or(mod.heavyOn, () => false),
    heavy: or(mod.heavy, async () => ({ entries: [], leaveOut: new Set<string>() })),
    heavyGroup: or(mod.heavyGroup, () => null),
    heavyText: or(mod.heavyText, async () => null),
    heavyPins: or(mod.heavyPins, async () => null),
  };
}

// The installed command says in one line that an adapter cannot be loaded; this repository's own lets the error through.
async function loaded(project: string): Promise<AdapterModule> {
  try {
    return await importAdapter(project);
  } catch (e) {
    if (!folderWasNamed()) throw e;
    const { kind, says } = shownError(e);
    throw new Refused(`wideawake: cannot load ${visibleLine(adapterFile(project, 'index.ts'))}: ${kind}`, says);
  }
}

export const loadAdapter = (project: string): Promise<AdapterModule> | undefined => (projects().includes(project) ? loaded(project) : undefined);
