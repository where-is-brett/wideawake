// Keeps each listed project's display up to date with its main, and builds it every hour, by `mac/keep.ts`:
// `node mac/keeper.ts --list <path>`. It also answers the chats of the projects whose spool has `live` switched on,
// which `wideawake keeper` does not: the installed command brings nothing of this file.
import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { parseMachineList } from '../machine/list.ts';
import { BUILD_LIMIT_MS, buildEnv, guard, log, refuse, runChild, serve } from './keep.ts';
import { readListFile } from './list-file.ts';
// Types alone: the chat's part is loaded when the program runs, so that a fault in loading it stops no build.
import type { Chats, ListedProject } from './live/chats.ts';
import { steadyClock, type RebuildProject } from './rebuild.ts';
import { loadAdapter, projects } from './registry.ts';

export { ender, runChild, stopBuilds } from './keep.ts';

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

// The chats, over the real ports. This is the one place where they are named. A fault in loading them stops no build.
async function startChats(projects: readonly ListedProject[], program: string, ticks: () => number): Promise<Chats | null> {
  try {
    const [{ chats }, { desk }, { nodeSocket }, { openRecord }, { token }, { checked }] = await Promise.all([
      import('./live/chats.ts'),
      import('./live/desk.ts'),
      import('./live/line.ts'),
      import('./live/record.ts'),
      import('./live/token.ts'),
      import('./live/wall.ts'),
    ]);
    return chats({
      projects,
      async adapter(id) {
        const loading = loadAdapter(id);
        if (loading === undefined) throw new Error('no adapter');
        return loading;
      },
      home: process.env['HOME'] ?? homedir(),
      program,
      env: buildEnv(),
      temp: tmpdir(),
      security: '/usr/bin/security',
      caffeinate: '/usr/bin/caffeinate',
      fetch,
      socket: nodeSocket,
      token,
      copies: checked,
      record: openRecord,
      desk,
      now: () => Date.now(),
      ticks,
      after(ms, run) {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
      random: () => Math.random(),
      log,
    });
  } catch {
    log('the chat\'s part cannot be loaded');
    return null;
  }
}

export function main(argv: readonly string[]): number {
  const [option, list] = argv;
  if (argv.length !== 2 || option !== '--list' || list === undefined) return refuse('usage: node mac/keeper.ts --list <path>');
  // Each build takes its spool from the list.
  if (process.env['WIDEAWAKE_SPOOL'] !== undefined) return refuse('keeper: --list and WIDEAWAKE_SPOOL together');
  const adapters = process.env['WIDEAWAKE_ADAPTERS'];
  if (adapters !== undefined && !isAbsolute(adapters)) return refuse('keeper: WIDEAWAKE_ADAPTERS must be an absolute folder');
  const program = process.env['WIDEAWAKE_PROGRAM'];
  if (program !== undefined && !isAbsolute(program)) return refuse('keeper: WIDEAWAKE_PROGRAM must be an absolute path');
  const text = readListFile(list);
  const parsed = text === null ? null : parseMachineList(text);
  if (parsed === null || 'unknownFormat' in parsed || parsed.problems.length > 0) return refuse('machine list refused');

  let chats: Chats | null = null;
  const end = guard(() => chats);
  const known = projects();
  const served: RebuildProject[] = [];
  const chatting: ListedProject[] = [];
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
    chatting.push({ id: p.id, repo: p.repo, folder: join(p.spool, 'spool'), site: p.site ?? null });
  }
  // Only these reach a build, whatever else the system started this program with.
  const env = buildEnv();
  if (adapters !== undefined) env['WIDEAWAKE_ADAPTERS'] = adapters;

  // A process for each build, because the spool is one setting of the environment.
  const command = join(import.meta.dirname, 'wideawake.ts');
  // One clock for the builds and the chats.
  const ticks = steadyClock(() => performance.now(), () => Date.now());
  serve(served, (id) => runChild(process.execPath, [command, '--list', list, '--project', id, 'build'], env, BUILD_LIMIT_MS), end, undefined, ticks);
  const home = process.env['HOME'] ?? homedir();
  void startChats(chatting, program ?? join(home, '.local/bin/claude'), ticks).then((started) => (chats = started));
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
