// The guard's command line.
//   guard run --pins <dir> [--key <file>]   strict: root-owned pins, the key from a file only its owner can read
//   guard run --test-root <dir>             one-user test mode: everything lives under <dir>, strict is off
//   guard restore --pins <dir>              run as the sessions' user: puts main back on the signed head (restore.ts)
//   guard recover --pins <dir> --candidate <ledger-file> --floor <seq> --github-ledger <file> --github-main <sha>
//     [--key <file>]                        run as the guard user, the daemon stopped: after a lost key, installs a
//                                           verified ledger copy with a key line for the new key, on a typed `yes`.
//                                           GitHub's ledger and main are fetched by the installer, as the App.
// Test-mode layout under <dir>: pins/ (pins.json, guard-pub.pem), guard-key.pem, inbox/, outbox/, work/,
// guard.git, ledger.jsonl, and a file:// target in the pins. In strict mode the guard's own files sit beside the
// pinned work folder, in its parent: ledger.jsonl, guard.git, guard-key.pem and github-app.pem.
// The ledger is read under every pinned guard key (guard-pub.pem, guard-pub-2.pem, ...): the pins are the anchor.
// Every path must be absolute. Exit codes: 0 stopped or done, 1 failed to start, a pass failed hard, or a refusal,
// 2 bad usage, 70 the working folder was lost.
import { createPrivateKey, createPublicKey, randomBytes, type KeyObject } from 'node:crypto';
import { closeSync, constants, fsyncSync, lstatSync, openSync, realpathSync, renameSync, rmSync, writeSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { cachedTokenFn, GITHUB_API, type pushSigned } from './copy.ts';
import { createDaemon, daemonPaths, runForever, type DaemonOptions } from './daemon.ts';
import { gitGuard } from './git.ts';
import { appendLine, headOf, readChain, type LedgerLine } from './ledger.ts';
import { loadPins } from './pins.ts';
import { restore } from './restore.ts';
import { GuardCwdLost, readPlain, readPlainStat, type takeFile } from './safe-path.ts';
import { fingerprint } from './sign.ts';
import { headLine } from './watch.ts';

export type CliDeps = {
  signal?: AbortSignal;
  now?: () => number;
  /** Errors and the daemon's log lines. */
  log?: (line: string) => void;
  /** The answer lines of restore and recover. */
  out?: (line: string) => void;
  /** One line typed by whoever runs recover. */
  readLine?: () => Promise<string>;
  /** Tests only: restore and recover read `--pins` without the owner and mode checks. */
  pinsStrict?: boolean;
  tickMs?: number;
  statusKeep?: number;
  takeFile?: typeof takeFile;
  push?: typeof pushSigned;
};

const USAGE =
  'usage: guard run (--pins <dir> [--key <file>] | --test-root <dir>) | guard restore --pins <dir> | guard recover --pins <dir> --candidate <ledger-file> --floor <seq> --github-ledger <file> --github-main <sha> [--key <file>]';
const KEY_CAP = 4 * 1024;
const APP_KEY_CAP = 16 * 1024;
const LEDGER_CAP = 64 * 1024 * 1024;
const EXIT_LOST = 70;
const SEQ = /^(0|[1-9][0-9]{0,15})$/;
const HEX40 = /^[0-9a-f]{40}$/;
/** The last resorts (naming the head by hand, or starting a new ledger) are the principal's own; recover never does them. */
const NOT_RECOVERED_HERE = 'that is not recovered here';

type Parsed =
  | { cmd: 'run'; mode: 'pins' | 'test'; dir: string; key?: string }
  | { cmd: 'restore'; dir: string }
  | { cmd: 'recover'; dir: string; candidate: string; floor: number; githubLedger: string; githubMain: string; key?: string };

const ALLOWED: Record<string, string[]> = {
  run: ['--pins', '--test-root', '--key'],
  restore: ['--pins'],
  recover: ['--pins', '--candidate', '--floor', '--github-ledger', '--github-main', '--key'],
};

function parse(argv: string[]): Parsed | string {
  const cmd = argv[0];
  if (cmd === undefined || !(cmd in ALLOWED)) return USAGE;
  const flags = new Map<string, string>();
  for (let i = 1; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === undefined || !ALLOWED[cmd]!.includes(k) || v === undefined || flags.has(k)) return USAGE;
    if (k !== '--floor' && k !== '--github-main' && (!isAbsolute(v) || v.includes('\0'))) return `${k} must be an absolute path`;
    flags.set(k, v);
  }
  const pins = flags.get('--pins');
  if (cmd === 'restore') return pins === undefined ? USAGE : { cmd, dir: pins };
  if (cmd === 'recover') {
    const candidate = flags.get('--candidate');
    const floor = flags.get('--floor');
    const githubLedger = flags.get('--github-ledger');
    const githubMain = flags.get('--github-main');
    if (pins === undefined || candidate === undefined || floor === undefined || githubLedger === undefined || githubMain === undefined) return USAGE;
    if (!SEQ.test(floor) || !Number.isSafeInteger(Number(floor))) return '--floor must be a whole number';
    if (!HEX40.test(githubMain)) return '--github-main must be a commit hash, 40 lowercase hex';
    return { cmd, dir: pins, candidate, floor: Number(floor), githubLedger, githubMain, key: flags.get('--key') };
  }
  const test = flags.get('--test-root');
  if ((pins === undefined) === (test === undefined)) return USAGE;
  if (test !== undefined && flags.has('--key')) return USAGE;
  if (pins !== undefined) return { cmd: 'run', mode: 'pins', dir: pins, key: flags.get('--key') };
  return { cmd: 'run', mode: 'test', dir: test! };
}

/** Reads the guard's private key. In strict mode the file must be its owner's and unreadable to anyone else. */
function loadKey(path: string, strict: boolean): KeyObject {
  const { data, st } = readPlainStat(path, KEY_CAP);
  if (strict && ((st.mode & 0o077) !== 0 || st.uid !== process.getuid!())) throw new Error('the key file must be owned by the guard and mode 0600');
  return createPrivateKey(data);
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** A second with nothing, and what was typed before the question is all read; input that goes on for the other is refused. */
const QUIET_MS = 1000;
const DROP_MS = 20_000;
/** ^C as a key: a terminal set to give each key makes no signal of it. */
const INTERRUPT = 3;

/**
 * Reads and drops what waits on a terminal, so that a yes typed before the question does not answer it. Key by key, so
 * that a part of a line counts too. It goes by time and not by one look: sudo may stand between with a terminal of its
 * own, and hands on what was typed when it gets to it. The terminal is then set as it was. False, and nothing may be
 * asked, on ^C, when keys never stop coming, and when the terminal is gone or cannot be set.
 */
function dropTyped(input: typeof process.stdin): Promise<boolean> {
  return new Promise((done) => {
    let quiet: NodeJS.Timeout | undefined;
    let most: NodeJS.Timeout | undefined;
    let heard = 0;
    let over = false;
    const end = (go: boolean): void => {
      if (over) return;
      over = true;
      clearTimeout(quiet);
      clearTimeout(most);
      input.off('data', typed).off('end', gone);
      // What is typed from here on stays with the terminal until the line is read.
      input.pause();
      input.setRawMode(false);
      done(go);
    };
    const gone = (): void => end(false);
    const wait = (): void => {
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        // A program that was stopped finds its time over before it has read what came: one more look at the input.
        const before = heard;
        setImmediate(() => {
          if (heard === before) end(true);
        });
      }, QUIET_MS);
    };
    const typed = (keys: Buffer): void => {
      heard += 1;
      if (keys.includes(INTERRUPT)) end(false);
      else wait();
    };
    // It stays for good: node says by an error event that a terminal cannot be set, also when it is set back, and one
    // that nobody listens for ends the program where it stands.
    input.on('error', gone);
    input.setRawMode(true);
    if (over) return;
    input.on('data', typed).on('end', gone);
    most = setTimeout(() => end(false), DROP_MS);
    input.resume();
    wait();
  });
}

/** The first line of standard input, or '' at its end. */
async function stdinLine(): Promise<string> {
  const rl = createInterface({ input: process.stdin, terminal: false });
  try {
    for await (const line of rl) return line;
    return '';
  } finally {
    rl.close();
  }
}

export async function main(argv: string[], deps: CliDeps = {}): Promise<number> {
  // The first thing: a daemon never works from a folder the sessions can write to. Every path here is absolute.
  process.chdir('/');
  const log = deps.log ?? ((l: string) => console.error(l));
  const parsed = parse(argv);
  if (typeof parsed === 'string') {
    log(`guard: ${parsed}`);
    return 2;
  }
  if (parsed.cmd === 'restore') return runRestore(parsed.dir, deps, log);
  if (parsed.cmd === 'recover') return runRecover(parsed, deps, log);
  const strict = parsed.mode === 'pins';
  let ctx;
  try {
    const pins = loadPins(strict ? parsed.dir : join(parsed.dir, 'pins'), { strict });
    const { guardRoot, ledgerPath, guardRepo } = daemonPaths(pins);
    const key = loadKey(parsed.key ?? (strict ? join(guardRoot, 'guard-key.pem') : join(parsed.dir, 'guard-key.pem')), strict);
    // The public keys the ledger may name: every pinned key, the install key first. The key used must be one.
    const pubs = pins.guardPubs;
    const now = deps.now ?? (() => Date.now());
    let tokenFn: () => Promise<string>;
    if (strict) {
      // The App key is read only when a token is first needed, and nothing here ever prints it.
      let inner: (() => Promise<string>) | undefined;
      tokenFn = async () => {
        inner ??= cachedTokenFn({
          fetchFn: (url, init) => fetch(url, init),
          apiBase: GITHUB_API,
          appId: pins.target.appId,
          installationId: pins.target.installationId,
          pem: readPlain(join(guardRoot, 'github-app.pem'), APP_KEY_CAP).toString('utf8'),
          now,
        });
        return inner();
      };
    } else {
      tokenFn = async () => 'test-token';
    }
    const o: DaemonOptions = { pins, key, pubs, ledgerPath, guardRepo, now, tokenFn, log };
    if (deps.takeFile !== undefined) o.takeFile = deps.takeFile;
    if (deps.push !== undefined) o.push = deps.push;
    if (deps.tickMs !== undefined) o.tickMs = deps.tickMs;
    if (deps.statusKeep !== undefined) o.statusKeep = deps.statusKeep;
    ctx = createDaemon(o);
  } catch (e) {
    log(`guard: could not start: ${message(e)}`);
    return 1;
  }
  try {
    await runForever(ctx, deps.signal ?? new AbortController().signal);
    return 0;
  } catch (e) {
    if (e instanceof GuardCwdLost) {
      log('guard: lost its working folder; exiting');
      return EXIT_LOST;
    }
    log(`guard: stopped: ${message(e)}`);
    return 1;
  }
}

/**
 * `guard restore`: one line out, and one more for each thing that was moved besides main: a second name of it, HEAD,
 * rules in .git/info/attributes; 0 restored, 1 refused.
 */
function runRestore(dir: string, deps: CliDeps, log: (l: string) => void): number {
  const out = deps.out ?? ((l: string) => console.log(l));
  let pins;
  try {
    pins = loadPins(dir, { strict: deps.pinsStrict ?? true });
  } catch (e) {
    log(`refused: ${message(e)}`);
    return 1;
  }
  const r = restore(pins, deps.now === undefined ? {} : { now: deps.now });
  if (!r.ok) {
    out(`refused: ${r.why}`);
    return 1;
  }
  out(`restored: main is back at the signed head${r.stray === undefined ? '' : `; the stray commits are on ${r.stray}`}`);
  for (const line of r.told ?? []) out(line);
  return 0;
}

/** Writes bytes to a new file (never through a link), fsynced, mode 0600. */
function writeNew(path: string, data: Buffer): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    let off = 0;
    while (off < data.length) off += writeSync(fd, data, off);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function fsyncDir(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * `guard recover`. The candidate and GitHub's ledger are copied into the guard's own folder first, and
 * every check runs on those copies: the candidate verifies under the pinned keys, it is this project's, its last seq
 * is at least the floor, and the guard's repository holds its head commit. It never rolls back or forks: GitHub's
 * ledger, which must verify, and the guard's own ledger and its local guard/ledger branch, each when it verifies,
 * are each a byte prefix of the candidate,
 * and GitHub's main is the `new` of one of its lines. The new key must be pinned, and never in force before. Only
 * then is the fingerprint printed and a `yes` asked for; on it a key line signed by the new key is appended and the
 * copy replaces the guard's ledger (a ledger it replaces is kept beside it). It never makes a key, never names a
 * head and never starts a new ledger: those last resorts are the principal's own.
 */
async function runRecover(a: Extract<Parsed, { cmd: 'recover' }>, deps: CliDeps, log: (l: string) => void): Promise<number> {
  const out = deps.out ?? ((l: string) => console.log(l));
  const strict = deps.pinsStrict ?? true;
  const now = deps.now ?? (() => Date.now());
  let tmp: string | null = null;
  let ghTmp: string | null = null;
  let localTmp: string | null = null;
  const refuse = (why: string): number => {
    log(`refused: ${why}`);
    return 1;
  };
  try {
    const pins = loadPins(a.dir, { strict });
    const pubs = pins.guardPubs;
    const { guardRoot, ledgerPath, guardRepo } = daemonPaths(pins);
    const key = loadKey(a.key ?? join(guardRoot, 'guard-key.pem'), strict);
    const newFp = fingerprint(createPublicKey(key));
    if (!pubs.some((p) => fingerprint(p) === newFp)) return refuse('the new key is not pinned');

    tmp = join(guardRoot, `.recover-${randomBytes(8).toString('hex')}.jsonl`);
    const bytes = readPlain(a.candidate, LEDGER_CAP);
    writeNew(tmp, bytes);
    ghTmp = join(guardRoot, `.recover-github-${randomBytes(8).toString('hex')}.jsonl`);
    const ghBytes = readPlain(a.githubLedger, LEDGER_CAP);
    writeNew(ghTmp, ghBytes);
    const chain = readChain(tmp, pubs);
    if (!chain.ok) return refuse(`the candidate does not verify: ${chain.why}`);
    const lines = chain.lines;
    const last = lines[lines.length - 1];
    if (last === undefined) return refuse('the candidate has no lines');
    if (lines.some((l) => l.project !== pins.project)) return refuse('the candidate is for another project');
    if (last.seq < a.floor) return refuse(`the candidate ends at seq ${last.seq}, below the floor ${a.floor}; ${NOT_RECOVERED_HERE}`);
    // Never behind GitHub, never a fork of it: GitHub's ledger, verified, is where the candidate starts, byte for
    // byte, and GitHub's main is a commit the candidate signed.
    const gh = readChain(ghTmp, pubs);
    if (!gh.ok) return refuse(`GitHub's ledger does not verify: ${gh.why}; ${NOT_RECOVERED_HERE}`);
    if (!isPrefix(ghBytes, bytes)) return refuse(`GitHub's ledger (${gh.lines.length} lines) is not a byte prefix of the candidate: the candidate is shorter, or forks from it; ${NOT_RECOVERED_HERE}`);
    if (!lines.some((l) => l.kind !== 'key' && l.new === a.githubMain)) return refuse(`GitHub's main ${a.githubMain} is not the new of a line in the candidate; ${NOT_RECOVERED_HERE}`);
    const head = headLine(lines).new;
    try {
      gitGuard(guardRepo, ['cat-file', '-e', `${head}^{commit}`], { work: pins.work });
    } catch {
      return refuse(`the guard repository does not hold the head commit ${head}`);
    }
    const keyLines = lines.filter((l) => l.kind === 'key');
    const inForce = keyLines.length === 0 ? fingerprint(pubs[0]!) : keyLines[keyLines.length - 1]!.new;
    if (newFp === inForce) return refuse('the new key is already in force');
    if (newFp === fingerprint(pubs[0]!) || keyLines.some((l) => l.new === newFp)) return refuse('the new key was in force before');
    // The guard's own ledger, when it verifies, is never cut or forked either: byte for byte, it starts the candidate.
    // (Its folder is the guard's alone and the daemon is stopped, so it cannot change between the two reads.)
    const existing = readChain(ledgerPath, pubs);
    if (existing.ok && !isPrefix(readPlain(ledgerPath, LEDGER_CAP), bytes)) {
      return refuse("the guard's ledger is longer than the candidate, or forks from it: it must be a byte prefix of the candidate");
    }
    // Nor the copy the guard committed to its local guard/ledger branch, read from the bare repository's objects
    // (never a working tree). A ledger file lost with lines GitHub never got must not drop them, and the copy job
    // must be able to carry the branch on from the installed ledger.
    const branch = localLedgerBranch(guardRepo, pins.target.ledgerRef, pins.work);
    if (branch !== null) {
      localTmp = join(guardRoot, `.recover-local-${randomBytes(8).toString('hex')}.jsonl`);
      writeNew(localTmp, branch);
      const local = readChain(localTmp, pubs);
      if (local.ok && !isPrefix(branch, bytes)) {
        return refuse(`the guard's local guard/ledger branch (${local.lines.length} lines) is not a byte prefix of the candidate: the candidate is shorter, or forks from it; use the branch's own ledger as the candidate`);
      }
    }

    out(`the candidate verifies: ${lines.length} lines, last seq ${last.seq}, head ${head}`);
    out(`new key fingerprint: ${newFp}`);
    // Only a yes that answers the question counts. A pipe gives the one answer it has.
    if (deps.readLine === undefined && process.stdin.isTTY && !(await dropTyped(process.stdin))) return refuse('not confirmed');
    out('type yes to append a key line for it and install this ledger');
    const answer = await (deps.readLine ?? stdinLine)();
    if (answer !== 'yes') return refuse('not confirmed');

    const time = now();
    if (!Number.isSafeInteger(time) || time < last.time) return refuse('the clock is earlier than the last line');
    const line: LedgerLine = { seq: lines.length, prev: headOf(lines), project: pins.project, kind: 'key', old: inForce, new: newFp, ids: [], time };
    appendLine(tmp, key, line, { inForce });
    const after = readChain(tmp, pubs);
    if (!after.ok || after.lines.length !== lines.length + 1) return refuse('the ledger with its key line does not verify');
    let replaced = false;
    try {
      lstatSync(ledgerPath);
      replaced = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    if (replaced) renameSync(ledgerPath, `${ledgerPath}.replaced-${time}`);
    renameSync(tmp, ledgerPath);
    tmp = null;
    fsyncDir(guardRoot);
    out(`recovered: seq ${line.seq} hands the ledger to the key ${newFp}${replaced ? `; the old ledger is kept as ledger.jsonl.replaced-${time}` : ''}`);
    return 0;
  } catch (e) {
    return refuse(message(e));
  } finally {
    if (tmp !== null) rmSync(tmp, { force: true });
    if (ghTmp !== null) rmSync(ghTmp, { force: true });
    if (localTmp !== null) rmSync(localTmp, { force: true });
  }
}

/**
 * The ledger.jsonl at the tip of the guard's local ledger branch, from the bare repository's objects; null when the
 * branch is not there or holds no such file (then there is nothing of it to keep).
 */
function localLedgerBranch(guardRepo: string, ref: string, work: string): Buffer | null {
  const g = (args: string[]) => gitGuard(guardRepo, args, { work });
  if (g(['for-each-ref', '--format=%(objectname)', ref]).trim() === '') return null;
  let text: string;
  try {
    text = g(['cat-file', 'blob', `${ref}:ledger.jsonl`]);
  } catch {
    return null;
  }
  const buf = Buffer.from(text, 'utf8');
  if (buf.length > LEDGER_CAP) throw new Error('the local guard/ledger branch is too big');
  return buf;
}

/** `a` is a byte-for-byte prefix of `b`. */
function isPrefix(a: Buffer, b: Buffer): boolean {
  return a.length <= b.length && b.subarray(0, a.length).equals(a);
}

// Node names this module by its real path; argv[1] may hold a link, which must not make the program a silent exit 0.
const realOrNone = (p: string | undefined): string | null => {
  try {
    return p !== undefined && isAbsolute(p) ? realpathSync(p) : null;
  } catch {
    return null;
  }
};
if (realOrNone(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
