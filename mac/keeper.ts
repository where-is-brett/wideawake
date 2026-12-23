// Keeps a project's display up to date with its main, and builds it every hour: `node mac/keeper.ts --list <path>` for
// each listed project, and `wideawake keeper`, through `keep`, for the one whose folder it is started in.
// It runs for months with nobody watching, so nothing here may leave a build unsettled or a process behind.
import { spawn } from 'node:child_process';
import { constants, existsSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { parseMachineList } from '../machine/list.ts';
import { readListFile } from './list-file.ts';
import { builtCommit, gitFolder, mainCommit } from './main-commit.ts';
import { LOOK_MS, rebuilder, steadyClock, type RebuildDeps, type RebuildProject } from './rebuild.ts';
import { loadAdapter, projectFolder, projects } from './registry.ts';
import { Refused, visibleLine } from './shown.ts';
import { checkoutFolder, spoolDir } from './spool.ts';

const BUILD_LIMIT_MS = 120_000;
const DRAIN_MS = 1000; // for the last output of a child that has ended
const MAX_KEPT = 4096; // of each output; the reason needs only its start
const MAX_REASON = 300;
const EVERY_MS = 3_600_000; // the page calls itself old after two hours, and not all it shows comes with a landing

type Result = Awaited<ReturnType<RebuildDeps['build']>>;
const no = (reason: string): Result => ({ ok: false, reason });

// Children still running, so that the program's end can kill them.
const running = new Set<number>();

// Each child leads a group of its own, so its git goes with it.
function killGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Nothing of the group is left.
  }
}

// Control and reordering characters are shown as text, so a reason cannot redraw the log.
const visible = (s: string): string => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

function reasonLine(output: string): string {
  const lines = output.split(/\r?\n/);
  // An uncaught error prints a place in the code first. What a message quotes is often a path, which stays out of the log.
  const error = lines.find((l) => /^\w*Error\b/.test(l));
  return error === undefined ? lines[0]! : error.split(/['"]/, 1)[0]!.trim();
}

function ending(code: number | null, signal: NodeJS.Signals | null, err: string, out: string): Result {
  if (signal !== null) return no(`ended by ${signal}`);
  if (code === 0) return { ok: true };
  // A refused display is told on the output, everything else on the error output.
  const line = reasonLine(err === '' ? out : err);
  return no(visible(line).slice(0, MAX_REASON) || `ended with ${code}`);
}

// Always settles: one build that never did would stop every project for good.
export function runChild(command: string, args: readonly string[], env: NodeJS.ProcessEnv, limitMs: number, cwd?: string): Promise<Result> {
  return new Promise((resolve) => {
    const notStarted = no('the build could not be started');
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, { env, cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      resolve(notStarted);
      return;
    }
    const { pid } = child;
    if (pid !== undefined) running.add(pid);
    // Once only: the system may give the number to another process later.
    const reap = (): void => {
      if (pid !== undefined && running.delete(pid)) killGroup(pid);
    };
    let out = '';
    let err = '';
    let done = false;
    let drain: NodeJS.Timeout | undefined;
    const settle = (result: Result): void => {
      if (done) return;
      done = true;
      clearTimeout(limit);
      clearTimeout(drain);
      reap();
      // Something outside the group may hold the outputs open; they are not waited for.
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve(result);
    };
    const limit = setTimeout(() => settle(no('took too long')), limitMs);
    // There are no outputs when the system could not make them.
    child.stdout?.setEncoding('utf8').on('data', (s: string) => {
      if (out.length < MAX_KEPT) out += s;
    });
    child.stderr?.setEncoding('utf8').on('data', (s: string) => {
      if (err.length < MAX_KEPT) err += s;
    });
    child.on('error', () => settle(notStarted));
    child.on('close', (code, signal) => settle(ending(code, signal, err, out)));
    // 'close' waits for the outputs, which something the child started may keep open.
    child.on('exit', (code, signal) => {
      // What a child leaves behind could hold files that the next build needs.
      reap();
      if (done) return;
      clearTimeout(limit);
      drain = setTimeout(() => settle(ending(code, signal, err, out)), DRAIN_MS);
    });
  });
}

// Never throws: a log that nobody reads must not stop the builds.
function log(line: string): void {
  try {
    process.stdout.write(`${new Date().toISOString()} ${line}\n`);
  } catch {
    // Nothing to tell it to.
  }
}

function refuse(line: string): number {
  process.stderr.write(`${line}\n`);
  return 2;
}

const buildEnv = (): NodeJS.ProcessEnv => ({ HOME: process.env['HOME'], USER: process.env['USER'], PATH: '/usr/bin:/bin' });

// How the program ends, with no child left behind. Set up before the first line of the log: whoever reads one may send a
// signal at once.
function guard(): (code: number) => void {
  // A closed pipe is reported as an event, which would end the program if nobody took it.
  process.stdout.on('error', () => {});
  const end = (code: number): void => {
    for (const pid of running) killGroup(pid);
    process.exit(code);
  };
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => end(0));
  return end;
}

// Looks at the projects for as long as the program runs. `over` gives a reason to end, when there is one.
function serve(served: readonly RebuildProject[], build: RebuildDeps['build'], end: (code: number) => void, over: () => string | null = () => null): void {
  log(`serves ${served.map((p) => p.id).join(', ') || 'no project'}`);
  const r = rebuilder(
    served,
    { now: steadyClock(() => performance.now(), () => Date.now()), mainCommit, builtCommit, build, log },
    { every: EVERY_MS },
  );
  const look = (): void => {
    // An upgrade removes the versioned path of the Node this runs on; no build could start after that. Asked outside
    // the look, which a long build holds.
    const why = existsSync(process.execPath) ? over() : 'its Node is gone';
    if (why !== null) {
      log(`ends: ${why}`);
      end(1);
    }
    void r.look();
  };
  look();
  setInterval(look, LOOK_MS);
}

export const KEEP_USAGE = 'usage: wideawake keeper [--project <name>]';
// The flag of macOS's open that takes the file's lock. Node names no constant for it, and macOS alone has it.
const O_EXLOCK = 0x20;

// One keeper for each data folder. The file is never closed: the system lets the lock go when this process dies, however
// it dies, and Node's files do not pass to a child. A file removed by hand lets a second keeper in, which does no harm,
// since a list is written whole. Gives the line that refuses, when another has it.
function lockFolder(dir: string): string | null {
  const file = join(dir, 'keeper.lock');
  try {
    openSync(file, constants.O_RDWR | constants.O_CREAT | O_EXLOCK | constants.O_NONBLOCK | constants.O_NOFOLLOW, 0o600);
    return null;
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    return code === 'EAGAIN' ? 'keeper: another keeper has this data folder' : `keeper: cannot lock ${visibleLine(file)}: ${code}`;
  }
}

// The version of the package this program is in; undefined while it cannot be read, as during an installation.
function packageVersion(): string | undefined {
  try {
    const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as { version?: unknown };
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}

// It runs for months with the code it began with, so it ends when another version is installed.
function upgraded(): () => string | null {
  let began = packageVersion();
  return () => {
    const now = packageVersion();
    if (now === undefined) return null;
    began ??= now;
    return now === began ? null : `the package is now ${visible(now).slice(0, MAX_REASON)}`;
  };
}

// `wideawake keeper`: `bin` is the installed command, which each build runs in the project's folder. Returns the exit
// code of a refusal; with 0 it goes on until the process ends.
export async function keep(args: readonly string[], bin: string): Promise<number> {
  const [option, named] = args;
  if (args.length !== 0 && (args.length !== 2 || option !== '--project')) return refuse(KEEP_USAGE);
  const over = upgraded();
  const name = named ?? projects()[0]!;
  const loading = loadAdapter(name);
  // A name of the wrong shape is never printed back.
  if (loading === undefined) return refuse(/^[a-z0-9-]+$/.test(name) ? `unknown project: ${name}` : 'unknown project');
  const folder = projectFolder();
  let repo: string;
  let spool: string;
  try {
    const adapter = await loading;
    if (adapter.defaultRepo === undefined) return refuse('keeper: the adapter gives no defaultRepo');
    if (checkoutFolder(folder) !== realpathSync.native(folder)) {
      return refuse("keeper: this is a git worktree, which would show a branch's page as the live one; start it in the main checkout");
    }
    repo = adapter.defaultRepo;
    // Asked here, since a build by hand takes folders in which no look could ever read main.
    if (gitFolder(repo) === null) {
      return refuse('keeper: defaultRepo must be the full path of the top folder of a git repository, not of a worktree or of a folder inside one');
    }
    spool = spoolDir(adapter.SPOOL);
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    // The line alone: what a project's own error says may hold its records, and a job keeps this output in a log.
    return refuse(e.message);
  }
  const taken = lockFolder(spool);
  if (taken !== null) return refuse(taken);

  const env = buildEnv();
  const set = process.env['WIDEAWAKE_SPOOL'];
  if (set !== undefined) env['WIDEAWAKE_SPOOL'] = set;
  const build = (): Promise<Result> => runChild(process.execPath, [bin, 'build', '--project', name], env, BUILD_LIMIT_MS, folder);
  const ends = (): string | null => (existsSync(folder) ? over() : 'its folder is gone');
  serve([{ id: name, repo, displayFile: join(spool, 'display.json') }], build, guard(), ends);
  return 0;
}

// The folder that holds the display, the same however the list spells it. Only the native form gives the disk's own
// letters, where the disk does not tell their case apart.
function displayFolder(spool: string): string {
  try {
    return realpathSync.native(join(spool, 'spool'));
  } catch {
    // Not there yet.
  }
  try {
    return join(realpathSync.native(spool), 'spool');
  } catch {
    return resolve(join(spool, 'spool'));
  }
}

function main(argv: readonly string[]): number {
  const [option, list] = argv;
  if (argv.length !== 2 || option !== '--list' || list === undefined) return refuse('usage: node mac/keeper.ts --list <path>');
  // Each build takes its spool from the list.
  if (process.env['WIDEAWAKE_SPOOL'] !== undefined) return refuse('keeper: --list and WIDEAWAKE_SPOOL together');
  const adapters = process.env['WIDEAWAKE_ADAPTERS'];
  if (adapters !== undefined && !isAbsolute(adapters)) return refuse('keeper: WIDEAWAKE_ADAPTERS must be an absolute folder');
  const text = readListFile(list);
  const parsed = text === null ? null : parseMachineList(text);
  if (parsed === null || 'unknownFormat' in parsed || parsed.problems.length > 0) return refuse('machine list refused');

  const end = guard();
  const known = projects();
  const served: RebuildProject[] = [];
  const spools = new Map<string, string>(); // folder to the project that has it
  for (const p of parsed.list.projects) {
    if (p.spool === undefined) continue;
    if (!known.includes(p.id)) {
      log(`left out ${p.id}: no adapter`);
      continue;
    }
    // Two with one spool would each undo the other's display for ever.
    const spool = displayFolder(p.spool);
    const first = spools.get(spool);
    if (first !== undefined) {
      log(`left out ${p.id}: ${first} has its spool`);
      continue;
    }
    spools.set(spool, p.id);
    served.push({ id: p.id, repo: p.repo, displayFile: join(p.spool, 'spool', 'display.json') });
  }
  // Only these reach a build, whatever else the system started this program with.
  const env = buildEnv();
  if (adapters !== undefined) env['WIDEAWAKE_ADAPTERS'] = adapters;

  // A process for each build, because the spool is one setting of the environment.
  const command = join(import.meta.dirname, 'wideawake.ts');
  serve(served, (id) => runChild(process.execPath, [command, '--list', list, '--project', id, 'build'], env, BUILD_LIMIT_MS), end);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
