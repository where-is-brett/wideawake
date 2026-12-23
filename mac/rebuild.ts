// When a project's display is built again: when main has moved, and by time where a time is given.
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
  failed?: { commit: string; until: number; step: number; byTime: boolean } | undefined;
  good?: number; // when the last good build ended
  told?: boolean; // the log's last word on the project is that it is not built
  said: Set<string>; // failures already logged
}

// Format 1 keeps a short commit in the display.
const from = (main: string, shown: string | null): boolean => shown !== null && main.startsWith(shown);

// A time for the waits that goes on through a Mac's sleep and never goes back. The one clock may stand still while the
// Mac sleeps and the wall clock can be set back, so each time it is asked it goes on by the larger of their two steps.
export function steadyClock(mono: () => number, wall: () => number): () => number {
  let [wasMono, wasWall, time] = [mono(), wall(), 0];
  return () => {
    const [isMono, isWall] = [mono(), wall()];
    time += Math.max(isMono - wasMono, isWall - wasWall, 0);
    [wasMono, wasWall] = [isMono, isWall];
    return time;
  };
}

// With `every`, each project is built at the first look, and again that long after its last good build.
export function rebuilder(projects: readonly RebuildProject[], deps: RebuildDeps, { every }: { every?: number } = {}): { look(): Promise<void> } {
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
      s.told = true;
      return;
    }
    s.unread = false;
    const current = from(main, deps.builtCommit(displayFile));
    // A failed build by time leaves the display from main, so that alone does not put it right.
    if (current && !(s.failed?.byTime && s.failed.commit === main)) {
      if (s.failed?.commit === main) s.good = deps.now(); // put right by hand
      s.failed = undefined;
      s.said.clear(); // the same failure after this is news
      if (every === undefined || (s.good !== undefined && deps.now() - s.good < every)) return;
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
        s.good = deps.now();
        // A build by time that shows what was shown is not news, unless the log still ends at a failure.
        if (s.told || !(current && from(main, shown))) deps.log(`built ${id} ${shown.slice(0, 12)}`);
        s.told = false;
        return;
      }
      reason = 'built, but not from main';
    } else {
      reason = result.reason;
    }
    const step = last ? Math.min(last.step + 1, RETRY_MS.length - 1) : 0;
    s.failed = { commit: main, until: deps.now() + RETRY_MS[step]!, step, byTime: current };
    const said = `${main} ${reason}`;
    if (!s.said.has(said)) deps.log(`not built ${id}: ${reason}`);
    s.said.add(said);
    s.told = true;
  }

  // One at a time, in the list's order.
  async function all(): Promise<void> {
    for (const s of states) await lookAt(s);
  }

  return {
    look: () => (running ??= all().finally(() => (running = undefined))),
  };
}
