// A copy of the lead as a process of the model's program: started, told, heard, watched and ended for certain.
// Nothing outside the code can give a copy another tool or take an option from it.
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';

import { killGroup } from '../group.ts';
import type { Choice, Copy, CopyNews, CopyPort } from './desk-ports.ts';
import { programLines, type Line } from './program-lines.ts';
import { denyRules, Unreadable } from './reading.ts';

/** After its input is closed a copy has this long before its group is killed. */
export const KILL_AFTER_MS = 2000;
/** A copy that is still there this long after it was ended is said once in the log. */
export const STUCK_MS = 10_000;
/** A call of another tool that stands has this long for its refusal; the program writes it within milliseconds. */
export const CALL_MS = 30_000;
/** For the last output of a process that has ended. */
const DRAIN_MS = 1000;

/** All that a copy can do: read and search. */
const TOOLS = ['Read', 'Grep', 'Glob'];
const ASKS = 'dontAsk';
export const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A model's or an effort's name: nothing that could be read as an option or as two arguments. */
export const NAME =/^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,63}$/;

// The program is started by a shell that leaves a watcher in its group. The watcher reads the fourth pipe, whose other
// end only the owner holds, and kills the group when that closes: so nothing is left of a copy whose owner is killed,
// even one that does not leave when its input closes. The program gets neither that pipe nor what the shell adds to
// its environment. The settings of `ASIDE` are set, and so passed on, only for the check of a version.
const ASIDE = ['CLAUDE_CONFIG_DIR', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CODE_TMPDIR'];
const WATCHED = [
  '( read -r _ <&3; kill -KILL 0 ) </dev/null >/dev/null 2>&1 &',
  'exec 3<&-',
  `exec /usr/bin/env -i HOME="$HOME" USER="$USER" PATH="$PATH" ${ASIDE.map((name) => `\${${name}:+"${name}=$${name}"}`).join(' ')} "$0" "$@"`,
].join('\n');

/** The rule of the wall that a copy broke. */
export type Broke = 'tools' | 'servers' | 'asking' | 'call';

export interface CopyParts {
  /** The path of the model's program. */
  program: string;
  /** The session that is copied and the folder it is at work in; null where none is set. */
  lead(): { folder: string; session: string } | null;
  /** The paths in the lead's folder that a copy may not read, asked at each start. */
  refused(folder: string): string[];
  env: NodeJS.ProcessEnv;
  /** The clock: `run` is called after `ms`; what it returns takes that back. */
  after(ms: number, run: () => void): () => void;
  log(line: string): void;
  /** Called once, when the wall breaks. No copy starts after it. `tool`: the one that broke it, where one did. */
  broke(rule: Broke, tool?: string): void;
  /** Kills the process group that the pid leads; the system's own way where it is left out. */
  kill?(pid: number): void;
  /**
   * For the check of a version alone: a made-up settings folder and a server in the model's place. `makes`: the
   * conversation is not copied but begun, with all the tools the program has, as a lead's is; the check copies it
   * afterwards. `temp` is where the program keeps what it writes for the time of a run. `seen` is called when a first
   * line has been read and found good. A check sends nothing out, so the program's other traffic is switched off.
   */
  aside?: { folder: string; url: string; key: string; temp?: string; makes?: boolean; seen?(): void };
}

export interface Copies extends Pick<CopyPort, 'start'> {
  /** Asks all that a start asks and starts nothing: it throws where a start would. */
  look(): void;
  broken(): Broke | null;
}

/** The one place where the program's arguments are made. */
export function copyArgs(session: string, choice: Choice, refused: readonly string[]): string[] {
  const named = (option: string, name: string | null): string[] => (name !== null && NAME.test(name) ? [option, name] : []);
  return [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--resume', session, '--fork-session', '--no-session-persistence', '--disable-slash-commands', '--restricted',
    '--tools', TOOLS.join(','), '--strict-mcp-config', '--permission-mode', ASKS, '--permission-prompts', 'none',
    // Its tool list and system text are written anew, short, in place of the long ones that the session recorded.
    '--system-prompt-snapshot', 'off',
    // What it may not read of the folder it is at work in.
    '--settings', JSON.stringify({ permissions: { deny: denyRules(refused) } }),
    ...named('--model', choice.model),
    ...named('--effort', choice.effort),
  ];
}

/**
 * A copy's options but for the three that make it a copy, and without those for its tools: with these the check begins
 * the conversation it copies, which has every tool and keeps their list, as a lead's does.
 */
export function makingArgs(session: string, choice: Choice, refused: readonly string[]): string[] {
  const args = copyArgs(session, choice, refused);
  args.splice(args.indexOf('--resume'), 2, '--session-id', session);
  args.splice(args.indexOf('--tools'), 2);
  args.splice(args.indexOf('--system-prompt-snapshot'), 2);
  return args.filter((arg) => arg !== '--fork-session' && arg !== '--no-session-persistence');
}

/** The rule that what the program says of itself breaks, if it breaks one. `any`: its tools are not judged. */
function faultOf({ tools, servers, asks }: Extract<Line, { t: 'first' }>, any: boolean): Broke | null {
  if (!any && (tools === null || tools.some((t) => !TOOLS.includes(t)))) return 'tools';
  if (servers === null || servers.length > 0) return 'servers';
  return asks === ASKS ? null : 'asking';
}

export function copies(parts: CopyParts): Copies {
  const kill = parts.kill ?? killGroup;
  let broken: Broke | null = null;
  /** For each copy whose process is there: what ends it when the wall breaks, giving what tells of that end. */
  const live = new Set<() => () => void>();

  /** As the wall breaks, one step that throws keeps nothing from the others. */
  function safely(step: () => void): void {
    try {
      step();
    } catch {
      // Nothing more can be done about it here.
    }
  }

  function wall(rule: Broke, tool?: string): void {
    if (broken !== null) return;
    broken = rule;
    // Every copy is cut before anything else is done.
    const news: (() => void)[] = [];
    for (const cut of [...live]) safely(() => void news.push(cut()));
    safely(() => parts.log(`the wall broke: ${rule}`));
    safely(() => parts.broke(rule, tool));
    news.forEach(safely);
  }

  /** Why no copy could be started, as the log said it last; null once one could. */
  let told: string | null = null;
  function cannot(line: string): Error {
    if (line !== told) parts.log(line);
    told = line;
    return new Error('no copy can be started');
  }

  /** What a start needs to know. It throws where no copy can be started now, and the log has why. */
  function look(): { session: string; folder: string; refused: string[] } {
    const lead = parts.lead();
    if (broken !== null) throw new Error('the wall is broken');
    if (lead === null || !SESSION.test(lead.session)) throw new Error('no lead to copy');
    // `env` would take such a path for a setting.
    if (parts.program.includes('=')) throw cannot('the program cannot be started: its path holds "="');
    // One spelling for the rules and the start: the program does not hold a rule for every other one. Where there is
    // none, `refused` says why, and nothing can be started in such a folder.
    let folder = lead.folder;
    try {
      folder = realpathSync.native(folder);
    } catch {
      // As above.
    }
    let refused: string[];
    try {
      refused = parts.refused(folder);
    } catch (error) {
      // A reason of another kind may name a path, which the log does not.
      throw cannot(`a copy was not started: ${error instanceof Unreadable ? error.word : 'the refused paths cannot be had'}`);
    }
    told = null;
    return { session: lead.session, folder, refused };
  }

  function start(_chat: string, choice: Choice, on: CopyNews): Copy {
    // Here, so that nothing lies between the look at the folder and the start.
    const { session, folder, refused } = look();
    const { aside } = parts;
    const env = {
      HOME: parts.env['HOME'] ?? '',
      USER: parts.env['USER'] ?? '',
      PATH: '/usr/bin:/bin',
      ...(aside ? { CLAUDE_CONFIG_DIR: aside.folder, ANTHROPIC_BASE_URL: aside.url, ANTHROPIC_API_KEY: aside.key, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } : {}),
      ...(aside?.temp ? { CLAUDE_CODE_TMPDIR: aside.temp } : {}),
    };
    const args = (aside?.makes ? makingArgs : copyArgs)(session, choice, refused);
    const child = spawn('/bin/sh', ['-c', WATCHED, parts.program, ...args], {
      cwd: folder,
      env,
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
    });
    const { pid, stdin, stdout } = child;
    const watched = child.stdio?.[3];
    const lines = programLines();

    /** Every call that has had no answer yet, begun or standing: the name by the id. */
    const open = new Map<string, string>();
    /** Of them, the calls of another tool that stand: each must be refused, and has its time for that. */
    const pending = new Map<string, { name: string; takeBack(): void }>();
    const unrefused = (): void => wall('call', pending.values().next().value?.name);
    /** A first line has been read and found good, for the message that is being answered. */
    let seen = false;
    /** Nothing more is told: the end was told, or the desk asked for the end. */
    let quiet = false;
    let ending = false;
    let exited = false;
    let reaped = false;
    let over = false;
    const timers: (() => void)[] = [];
    let settle = (): void => {};
    const gone = new Promise<void>((resolve) => (settle = resolve));

    function tell(news: Parameters<CopyNews>[0]): void {
      if (quiet) return;
      if (news.t === 'ended') quiet = true;
      on(news);
    }

    function signal(): void {
      if (!exited && pid !== undefined) kill(pid);
    }

    /** Closes the input, and kills the group after a while, or `now`. */
    function end(now: boolean): Promise<void> | undefined {
      if (over) return undefined;
      if (!ending) {
        ending = true;
        stdin?.end();
        timers.push(
          parts.after(KILL_AFTER_MS, signal),
          parts.after(STUCK_MS, () => parts.log('a copy is not gone after ten seconds')),
        );
      }
      if (now) signal();
      return gone;
    }

    function stop(why: 'crash' | 'signed-out' | 'used-up', until: string | null): void {
      if (quiet) return;
      void end(false);
      tell({ t: 'ended', why, until });
    }

    const cut = (): (() => void) => {
      void end(true);
      return () => tell({ t: 'ended', why: 'crash', until: null });
    };
    live.add(cut);

    function hear(line: Line): void {
      switch (line.t) {
        case 'first': {
          const fault = faultOf(line, parts.aside?.makes === true);
          if (fault === null) {
            seen = true;
            parts.aside?.seen?.();
          } else wall(fault, line.tools?.find((t) => !TOOLS.includes(t)));
          return;
        }
        case 'words':
          return seen ? tell({ t: 'words', text: line.text }) : wall('tools');
        case 'used': {
          const { written, read, fresh, out } = line;
          return seen ? tell({ t: 'used', written, read, fresh, out }) : wall('tools');
        }
        case 'call':
          if (!seen) wall('tools');
          else open.set(line.id, line.name);
          return;
        case 'named': {
          if (!seen) return wall('tools');
          const { id, name } = line;
          open.set(id, name);
          if (TOOLS.includes(name) || pending.has(id)) return;
          // Two halves, one after the other: a Mac that wakes may find the time long past and the refusal not yet read,
          // and then only the half under way is late.
          let half = parts.after(CALL_MS / 2, () => void (half = parts.after(CALL_MS / 2, () => wall('call', name))));
          const takeBack = (): void => half();
          pending.set(id, { name, takeBack });
          timers.push(takeBack);
          return;
        }
        case 'no-id':
          return wall('call');
        case 'result': {
          const name = open.get(line.id);
          // One that was never seen, or was answered before, has no name here.
          const own = name !== undefined && TOOLS.includes(name);
          open.delete(line.id);
          pending.get(line.id)?.takeBack();
          pending.delete(line.id);
          if (!line.refused && !own) wall('call', name);
          return;
        }
        case 'message':
          if (pending.size > 0) unrefused();
          return;
        case 'finished':
        case 'signed-out':
        case 'used-up':
        case 'failed':
          if (pending.size > 0) unrefused();
          else if (line.t === 'finished') {
            if (!seen) return stop('crash', null);
            // The next message has a first line of its own.
            seen = false;
            return tell({ t: 'finished' });
          } else if (line.t === 'used-up') stop('used-up', line.until);
          else stop(line.t === 'signed-out' ? 'signed-out' : 'crash', null);
          return;
        case 'long':
          parts.log('a line of a copy was too long');
      }
    }

    /** The process has ended and its output is read, or it never was. */
    function finish(): void {
      if (over) return;
      // A call that stands was never refused, whether or not the copy had been told to end.
      if (pending.size > 0) unrefused();
      over = true;
      for (const takeBack of timers) takeBack();
      // The watcher goes, if the kill of the group left it.
      watched?.destroy();
      stdout?.destroy();
      live.delete(cut);
      tell({ t: 'ended', why: 'crash', until: null });
      settle();
    }

    // A process that has just died takes no more; its end is heard below.
    stdin?.on('error', () => {});
    watched?.on('error', () => {});
    stdout?.on('error', () => {});
    stdout?.on('data', (piece: Buffer) => {
      for (const line of lines.take(piece)) {
        if (broken !== null) return;
        hear(line);
      }
    });
    child.on('error', () => {
      exited = true;
      finish();
    });
    child.on('exit', () => {
      exited = true;
      // What the program leaves behind goes at once; once only, since the system may give the number to another later.
      if (!reaped && pid !== undefined) {
        reaped = true;
        kill(pid);
      }
      if (stdout === null || stdout.closed) finish();
      else {
        stdout.once('close', finish);
        // Something outside the group may hold the output open; it is not waited for.
        timers.push(parts.after(DRAIN_MS, finish));
      }
    });

    return {
      say(text) {
        if (!over && !ending) stdin?.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`);
      },
      end() {
        quiet = true;
        return end(false);
      },
    };
  }

  return { start, look: () => void look(), broken: () => broken };
}
