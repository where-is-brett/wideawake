// Keeps each listed project's display up to date with its main: `node mac/keeper.ts --list <path>`.
// It runs for months with nobody watching, so nothing here may leave a build unsettled or a process behind.
import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { parseMachineList } from '../machine/list.ts';
import { readListFile } from './list-file.ts';
import { builtCommit, mainCommit } from './main-commit.ts';
import { LOOK_MS, rebuilder, type RebuildDeps, type RebuildProject } from './rebuild.ts';
import { projects } from './registry.ts';

const BUILD_LIMIT_MS = 120_000;
const DRAIN_MS = 1000; // for the last output of a child that has ended
const MAX_KEPT = 4096; // of each output; the reason needs only its start
const MAX_REASON = 300;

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
export function runChild(command: string, args: readonly string[], env: NodeJS.ProcessEnv, limitMs: number): Promise<Result> {
  return new Promise((resolve) => {
    const notStarted = no('the build could not be started');
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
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

  // A closed pipe is reported as an event, which would end the program if nobody took it.
  process.stdout.on('error', () => {});

  // Before the first line of the log: whoever reads one may send a signal at once.
  const end = (code: number): void => {
    for (const pid of running) killGroup(pid);
    process.exit(code);
  };
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => end(0));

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
  log(`serves ${served.map((p) => p.id).join(', ') || 'no project'}`);

  // Only these reach a build, whatever else the system started this program with.
  const env: NodeJS.ProcessEnv = { HOME: process.env['HOME'], USER: process.env['USER'], PATH: '/usr/bin:/bin' };
  if (adapters !== undefined) env['WIDEAWAKE_ADAPTERS'] = adapters;

  // A process for each build, because the spool is one setting of the environment.
  const command = join(import.meta.dirname, 'wideawake.ts');
  const r = rebuilder(served, {
    // Not the wall clock: one set back would stretch a wait.
    now: () => performance.now(),
    mainCommit,
    builtCommit,
    build: (id) => runChild(process.execPath, [command, '--list', list, '--project', id, 'build'], env, BUILD_LIMIT_MS),
    log,
  });

  const look = (): void => {
    // An upgrade removes the versioned path of the Node this runs on; no build could start after that. Asked outside
    // the look, which a long build holds.
    if (!existsSync(process.execPath)) {
      log('ends: its Node is gone');
      end(1);
    }
    void r.look();
  };
  look();
  setInterval(look, LOOK_MS);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
