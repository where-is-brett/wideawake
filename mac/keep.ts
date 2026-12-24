// Keeps displays up to date with their project's main, and builds them every hour: `wideawake keeper`, through `keep`,
// for the project whose folder it is started in, and what `mac/keeper.ts` needs of the same for each listed project.
// It runs for months with nobody watching, so nothing here may leave a build unsettled or a process behind.
// The installed command brings this file and not the chat: nothing here imports the chat's part, not even a type.
import { spawn } from 'node:child_process';
import { constants, existsSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
// Each child here leads a group of its own, so its git goes with it.
import { killGroup } from './group.ts';
import { builtCommit, gitFolder, mainCommit } from './main-commit.ts';
import { LOOK_MS, rebuilder, steadyClock, type RebuildDeps, type RebuildProject } from './rebuild.ts';
import { loadAdapter, projectFolder, projects } from './registry.ts';
import { Refused, visibleLine } from './shown.ts';
import { checkoutFolder, spoolDir } from './spool.ts';

export const BUILD_LIMIT_MS = 120_000;
const DRAIN_MS = 1000; // for the last output of a child that has ended
const MAX_KEPT = 4096; // of each output; the reason needs only its start
const MAX_REASON = 300;
const EVERY_MS = 3_600_000; // the page calls itself old after two hours, and not all it shows comes with a landing

type Result = Awaited<ReturnType<RebuildDeps['build']>>;
const no = (reason: string): Result => ({ ok: false, reason });

// Children still running, so that the program's end can kill them.
const running = new Set<number>();
// Set while the chats are closed at the program's end: no build starts then, and none is told of.
let closing = false;
/** How long the chats have to close. */
const END_MS = 5000;

// Control and reordering characters are shown as text, so a reason cannot redraw the log.
const visible = (s: string): string => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

function reasonLine(output: string): string {
  const lines = output.split(/\r?\n/);
  // An uncaught error prints a place in the code first. What a message quotes is often a path, which stays out of the log.
  const error = lines.find((l) => /^\w*Error\b/.test(l));
  return error === undefined ? lines[0]! : error.split(/['"]/, 1)[0]!.trim();
}

// A log that is kept in a file holds no words of an error: they may be a path or a person's. What it may hold of a
// build that failed is the error's name and code, a refused display's number, or its place and rule as `wideawake build`
// prints them: names of fields, numbers and one of two words.
const STATUS_LINE = /^display refused \((\d{3})\): /;
const ERROR_LINE = /^([A-Za-z0-9]{0,35}Error)(?: \[([A-Z0-9_]{1,40})\])?(?::|$)/;
const CAUGHT_LINE = /^could not read the project's records: (\S+)$/;
// As `mac/keeper-job.ts` has them, whose head cannot import this file.
const NAME = /^(?=.{1,40}$)[A-Za-z0-9]*Error$/;
const CODE = /^(?:[A-Z][A-Z0-9_]{0,39}|-?[0-9]{1,4})$/;
const REFUSED_LINE = /^refused: (?:project|vocab|groups|items|decided|reworked|heavy|plan|usage)(?:\[\d{1,7}\]|\.[A-Za-z]{1,20}){0,8} (?:email|phone)$/;
const CODE_LINE = /^ {2}code: (?:'([A-Z0-9_]{1,40})'|(-?\d{1,15})),?$/;

function keptReason(code: number | null, err: string, out: string): string {
  const lines = err.split(/\r?\n/);
  for (const line of lines) {
    const caught = CAUGHT_LINE.exec(line);
    if (caught !== null) return NAME.test(caught[1]!) ? caught[1]! : 'Error';
    const status = STATUS_LINE.exec(line);
    if (status !== null) return `display refused (${status[1]})`;
    const error = ERROR_LINE.exec(line);
    if (error === null) continue;
    let said = error[2];
    // What Node shows of an error's own parts stands below its stack; a message, which may hold such a line, above it.
    const stack = lines.findLastIndex((l) => /^ {4}at /.test(l));
    if (stack >= 0) {
      for (const part of lines.slice(stack + 1)) {
        const found = CODE_LINE.exec(part);
        if (found !== null) said = found[1] ?? found[2];
      }
    }
    return said === undefined || !CODE.test(said) ? error[1]! : `${error[1]} ${said}`;
  }
  // A refused display is told on the output, whatever else, a warning say, is on the error output.
  const first = out.split(/\r?\n/, 1)[0]!;
  return REFUSED_LINE.test(first) ? first : `ended with ${code}`;
}

function ending(code: number | null, signal: NodeJS.Signals | null, err: string, out: string): Result {
  if (signal !== null) return no(`ended by ${signal}`);
  if (code === 0) return { ok: true };
  if (kept !== null) return no(keptReason(code, err, out));
  // A refused display is told on the output, everything else on the error output.
  const line = reasonLine(err === '' ? out : err);
  return no(visible(line).slice(0, MAX_REASON) || `ended with ${code}`);
}

/** From here on no build is started or told of: the program is about to exit. */
export const stopBuilds = (): void => void (closing = true);

// Always settles until the program's end begins: one build that never did would stop every project for good.
export function runChild(command: string, args: readonly string[], env: NodeJS.ProcessEnv, limitMs: number, cwd?: string): Promise<Result> {
  return new Promise((resolve) => {
    if (closing) return;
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
      if (done || closing) return;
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

// Where a program keeps a log of its own, every line goes there and not to the output.
let kept: ((line: string) => void) | null = null;
export const keepLog = (write: (line: string) => void): void => void (kept = write);

// Never throws: a log that nobody reads must not stop the builds.
export function log(line: string): void {
  try {
    const dated = `${new Date().toISOString()} ${line}`;
    if (kept === null) process.stdout.write(`${dated}\n`);
    else kept(dated);
  } catch {
    // Nothing to tell it to.
  }
}

export function refuse(line: string): number {
  process.stderr.write(`${line}\n`);
  if (kept !== null) log(line);
  return 2;
}

export const buildEnv = (): NodeJS.ProcessEnv => ({ HOME: process.env['HOME'], USER: process.env['USER'], PATH: '/usr/bin:/bin' });

/** What the end asks of the chats, where there are any. */
export interface Closing {
  on(): boolean;
  close(): Promise<void>;
}

export interface Ending {
  chats(): Closing | null;
  /** No build is started or told of from here on. */
  stop(): void;
  /** Kills the builds under way. */
  kill(): void;
  exit(code: number): void;
  after(ms: number, run: () => void): void;
}

/**
 * The program's end. With no chat on it exits at once. With one it kills the builds, closes the chats and exits when
 * they are closed, after `END_MS` at the latest, whatever is still open; a second signal exits at once.
 */
export function ender(p: Ending): (code: number, signal: boolean) => void {
  let began = false;
  return (code, signal) => {
    const out = (): void => {
      p.kill();
      p.exit(code);
    };
    // A reason of the program's own that comes again while the chats close.
    if (began && !signal) return;
    const chats = p.chats();
    if (began || chats === null || !chats.on()) return out();
    began = true;
    p.stop();
    p.kill();
    p.after(END_MS, out);
    void chats.close().then(out, out);
  };
}

// How the program ends, with no child left behind. Set up before the first line of the log: whoever reads one may send a
// signal at once.
export function guard(chats: () => Closing | null = () => null): (code: number) => void {
  // A closed pipe is reported as an event, which would end the program if nobody took it.
  process.stdout.on('error', () => {});
  const end = ender({
    chats,
    stop: stopBuilds,
    kill() {
      // Once only: the system may give the number to another process later.
      for (const pid of running) if (running.delete(pid)) killGroup(pid);
    },
    exit: (code) => process.exit(code),
    after: (ms, run) => void setTimeout(run, ms),
  });
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => end(0, true));
  return (code) => end(code, false);
}

// Looks at the projects for as long as the program runs. `over` gives a reason to end, when there is one.
export function serve(
  served: readonly RebuildProject[],
  build: RebuildDeps['build'],
  end: (code: number) => void,
  over: () => string | null = () => null,
  now: () => number = steadyClock(() => performance.now(), () => Date.now()),
): void {
  log(`serves ${served.map((p) => p.id).join(', ') || 'no project'}`);
  const r = rebuilder(served, { now, mainCommit, builtCommit, build, log }, { every: EVERY_MS });
  const look = (): void => {
    if (closing) return;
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
