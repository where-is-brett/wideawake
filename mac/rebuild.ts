// When a project's display is built again.
export const LOOK_MS = 10_000;
export const RETRY_MS: readonly number[] = [60_000, 300_000, 900_000]; // the last one repeats

export interface RebuildProject { id: string; repo: string; displayFile: string }
export interface RebuildDeps {
  now(): number;
  mainCommit(repo: string): Promise<string>;
  builtCommit(displayFile: string): string | null;
  build(id: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  log(line: string): void;
}

interface State {
  project: RebuildProject;
  unread: boolean;
  failed?: { commit: string; until: number; step: number } | undefined;
  said: Set<string>; // failures already logged
}

// Format 1 keeps a short commit in the display.
const from = (main: string, shown: string | null): boolean => shown !== null && main.startsWith(shown);

export function rebuilder(projects: readonly RebuildProject[], deps: RebuildDeps): { look(): Promise<void> } {
  const states: State[] = projects.map((project) => ({ project, unread: false, said: new Set() }));
  let running: Promise<void> | undefined;

  async function lookAt(s: State): Promise<void> {
    const { id, repo, displayFile } = s.project;
    let main: string;
    try {
      main = await deps.mainCommit(repo);
    } catch {
      if (!s.unread) deps.log(`not built ${id}: main cannot be read`);
      s.unread = true;
      return;
    }
    s.unread = false;
    if (from(main, deps.builtCommit(displayFile))) {
      s.failed = undefined;
      s.said.clear(); // the same failure after this is news
      return;
    }
    // A main that has moved does not wait.
    const last = s.failed?.commit === main ? s.failed : undefined;
    if (last && deps.now() < last.until) return;

    let result: Awaited<ReturnType<RebuildDeps['build']>>;
    try {
      result = await deps.build(id);
    } catch {
      result = { ok: false, reason: 'the build could not be started' };
    }
    let reason: string;
    if (result.ok) {
      // main may have moved during the build: the display may name the commit from before it or the one there now.
      const shown = deps.builtCommit(displayFile);
      if (shown !== null && (from(main, shown) || from(await deps.mainCommit(repo).catch(() => ''), shown))) {
        s.failed = undefined;
        s.said.clear();
        deps.log(`built ${id} ${shown.slice(0, 12)}`);
        return;
      }
      reason = 'built, but not from main';
    } else {
      reason = result.reason;
    }
    const step = last ? Math.min(last.step + 1, RETRY_MS.length - 1) : 0;
    s.failed = { commit: main, until: deps.now() + RETRY_MS[step]!, step };
    const said = `${main} ${reason}`;
    if (!s.said.has(said)) deps.log(`not built ${id}: ${reason}`);
    s.said.add(said);
  }

  // One at a time, in the list's order.
  async function all(): Promise<void> {
    for (const s of states) await lookAt(s);
  }

  return {
    look: () => (running ??= all().finally(() => (running = undefined))),
  };
}
