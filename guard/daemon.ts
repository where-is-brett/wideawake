// The guard daemon: one pass (runOnce) takes the inbox, judges main against the signed ledger, writes the signed
// status and the ledger copy, and starts the push to the copy; runForever repeats it on file events and a tick.
// Standing rules: no relative paths; every child process is git through git.ts, which always sets `cwd`;
// runForever changes to `/` first; GuardCwdLost is never caught here, it ends the daemon (the CLI exits at once).
// A missing or broken ledger means nothing is written, signed or created: the pass only logs and tries again.
import { createHash, createPublicKey, randomBytes, type KeyObject } from 'node:crypto';
import {
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  watch as fsWatch,
  writeSync,
  type FSWatcher,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { pushSigned, unconfirmed, type CopyContext } from './copy.ts';
import { gitGuard } from './git.ts';
import { shown } from './head-objects.ts';
import { handleLanding, parseRequest, BUNDLE_CAP, REQUEST_CAP, type LandingContext } from './landing.ts';
import { appendLine, headOf, readChain, type LedgerLine } from './ledger.ts';
import { commitOfMain, NotMain } from './main-commit.ts';
import { readMain, secondNames, type MainReading, type Sign } from './main-reader.ts';
import type { Pins } from './pins.ts';
import { GuardCwdLost, readPlain, takeFile, walkDir, WalkMoved } from './safe-path.ts';
import { fingerprint, signBytes, verifyBytes } from './sign.ts';
import { headLine, initialWatch, judge, statusFields, type Status, type WatchState } from './watch.ts';

export const STATUS_EVERY_MS = 60_000;
export const STATUS_KEEP = 1440;
export const TICK_MS = 60_000;
export const DEBOUNCE_MS = 250;
export const BUNDLE_WAIT_MS = 10_000;
/** How long git may give no answer before pushes before the log says it a second time. */
export const UNANSWERED_MS = 600_000;
/** The shortest time between two log lines about second names of main. */
const SECOND_EVERY_MS = 60_000;
const SCAN_STATUS = 50;

/** A failure the daemon must not carry on after (a key that is not in force): the CLI exits. */
export class GuardFatal extends Error {}
const HEX40 = /^[0-9a-f]{40}$/;
const STATUS_FILE = /^status-(\d+)\.json$/;
const NOTICE_FILE = /^restore-\d{1,20}\.notice$/;
const NOTICE_CAP = 4 * 1024;
const SEEN_CAP = 64;
/** How long after the ok that ends an alarm a restore notice still writes the returned line. */
export const RETURN_WINDOW_MS = 60_000;

export type DaemonOptions = {
  pins: Pins;
  /** The one private key: it signs. It must be the key in force at the end of the ledger. */
  key: KeyObject;
  /** The public keys the ledger may name, the install key first. */
  pubs: KeyObject[];
  ledgerPath: string;
  /** The guard's own bare repository. */
  guardRepo: string;
  /** Integer milliseconds. */
  now: () => number;
  tokenFn: () => Promise<string>;
  log?: (line: string) => void;
  /** Replaceable in tests. */
  push?: typeof pushSigned;
  takeFile?: typeof takeFile;
  /** Replaceable in tests: the git that reconcile runs. */
  git?: typeof gitGuard;
  /** Replaceable in tests: fs.watch. */
  watch?: typeof fsWatch;
  /** How many of each of the status, refused and signed files are kept. */
  statusKeep?: number;
  tickMs?: number;
};

type Internal = {
  started: boolean;
  watch: WatchState;
  persisted: string;
  /** The last save of watch.json failed: landings are refused with io until one succeeds. */
  saveFailed: boolean;
  /** watch.json was corrupt at start; startUp settles the state once the outbox can be read. */
  corrupt: boolean;
  rawExcursions: number;
  /** GuardCwdLost passed through: nothing more is started. */
  dead: boolean;
  /** The inbox was not the pinned folder in this pass (an alarm for the pass only). */
  inboxPass: boolean;
  /**
   * Latched for the life of the process: main of the guard repository could not be made the ledger head (the commit is
   * not there, main cannot be put back, or, outside a push, git could not be asked). Nothing is then pushed or mended.
   */
  forcedAlarm: boolean;
  /** Git has given no answer before a push since `since`; `saidAgain` once the long silence is logged. */
  silent: { since: number; saidAgain: boolean } | null;
  /** How the guard's branch files stood when main was last found at the head (markOf); null when it has to be asked. */
  mark: string | null;
  /** Latched for the life of the process: the inbox was swapped or moved. */
  inboxMoved: boolean;
  /** The last line said about second names of main; null after a reading without one. */
  secondSaid: string | null;
  /** When the last such line was said, kept also while there is no second name. */
  secondAt: number | null;
  broken: string | null;
  /** A request seen without its bundle: the clock at which it was first seen. */
  waiting: Map<string, number>;
  skipped: Set<string>;
  pushing: Promise<void> | null;
  /** A signature came while a push was in flight: one more push follows it. */
  pushAgain: boolean;
  lastStatus: { at: number; key: string } | null;
  lastLedger: string | null;
  last: { lines: LedgerLine[] } | null;
  /** The hashes main was read at during the alarm that stands now (at most SEEN_CAP). */
  alarmSeen: Set<string>;
  /** The first ok after an alarm: a restore notice that matches it within RETURN_WINDOW_MS writes a returned line. */
  returnWindow: { at: number; head: string; seen: Set<string> } | null;
};

export type DaemonContext = Required<Omit<DaemonOptions, 'tickMs' | 'statusKeep'>> & { tickMs: number; statusKeep: number; st: Internal };

/** Where the guard keeps its own files, next to the work folder: the ledger and the guard repository. */
export function daemonPaths(pins: Pins): { guardRoot: string; ledgerPath: string; guardRepo: string } {
  const guardRoot = dirname(pins.work);
  return { guardRoot, ledgerPath: join(guardRoot, 'ledger.jsonl'), guardRepo: join(guardRoot, 'guard.git') };
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ---- the watch state on disk ----

/** An atomic write: a `.tmp-` file in the folder, fsynced, renamed into place, then the folder fsynced. */
function writeAtomic(dir: string, name: string, data: string | Buffer): void {
  const tmp = join(dir, `.tmp-${randomBytes(8).toString('hex')}`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
  try {
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    let off = 0;
    while (off < buf.length) off += writeSync(fd, buf, off);
    fsyncSync(fd);
  } catch (e) {
    closeSync(fd);
    rmSync(tmp, { force: true });
    throw e;
  }
  closeSync(fd);
  try {
    renameSync(tmp, join(dir, name));
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  const d = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    fsyncSync(d);
  } finally {
    closeSync(d);
  }
}

const watchText = (w: WatchState): string =>
  JSON.stringify({ excursions: w.excursions, inAlarm: w.inAlarm, behindUsed: [...w.behindUsed].sort((a, b) => a - b), githubBehind: w.githubBehind });

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/**
 * Reads work/watch.json. A missing file is a first start. A file that cannot be read or does not have the shape
 * fails closed: in alarm, and one excursion more than the file can still tell us (none if it tells us nothing).
 */
export function loadWatch(work: string): WatchState {
  return loadWatchInfo(work).state;
}

/** loadWatch, and whether the file was corrupt and the excursions it still told us (0 when none). */
export function loadWatchInfo(work: string): { state: WatchState; corrupt: boolean; raw: number } {
  let text: string;
  try {
    text = readFileSync(join(work, 'watch.json'), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { state: initialWatch(), corrupt: false, raw: 0 };
    return { state: { ...initialWatch(), inAlarm: true, excursions: 1 }, corrupt: true, raw: 0 };
  }
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    v = null;
  }
  const o = v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  if (
    o !== null &&
    Object.keys(o).sort().join(',') === 'behindUsed,excursions,githubBehind,inAlarm' &&
    isCount(o.excursions) &&
    typeof o.inAlarm === 'boolean' &&
    isCount(o.githubBehind) &&
    Array.isArray(o.behindUsed) &&
    o.behindUsed.every((n) => typeof n === 'number' && Number.isSafeInteger(n))
  ) {
    return { state: { excursions: o.excursions, inAlarm: o.inAlarm, behindUsed: new Set(o.behindUsed as number[]), githubBehind: o.githubBehind }, corrupt: false, raw: o.excursions };
  }
  const raw = o !== null && isCount(o.excursions) ? o.excursions : 0;
  return { state: { ...initialWatch(), inAlarm: true, excursions: raw + 1 }, corrupt: true, raw };
}

function saveWatch(ctx: DaemonContext): void {
  const text = watchText(ctx.st.watch);
  if (text === ctx.st.persisted && !ctx.st.saveFailed) return;
  try {
    writeAtomic(ctx.pins.work, 'watch.json', text);
    ctx.st.persisted = text;
    ctx.st.saveFailed = false;
  } catch (e) {
    if (!ctx.st.saveFailed) ctx.log(`the watch state could not be saved: ${message(e)}; landings are refused until it can be`);
    ctx.st.saveFailed = true;
  }
}

// ---- construction and start-up ----

/** The fingerprint of the key in force: the last key line's `new`, else the install key's. */
function keyInForce(lines: LedgerLine[], pubs: KeyObject[]): string {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (l !== undefined && l.kind === 'key') return l.new;
  }
  return fingerprint(pubs[0]!);
}

function checkKey(ctx: DaemonContext, lines: LedgerLine[]): void {
  if (fingerprint(createPublicKey(ctx.key)) !== keyInForce(lines, ctx.pubs)) throw new GuardFatal('the guard key is not the key in force in the ledger; refusing to go on');
}

/**
 * Makes the daemon's context. Nothing is read from the guard's folders except the watch state and, when the
 * ledger is readable, the key check: a key that is not the one in force refuses to start (it throws).
 */
export function createDaemon(o: DaemonOptions): DaemonContext {
  if (o.pubs.length === 0) throw new Error('the guard needs at least one public key');
  const fp = fingerprint(createPublicKey(o.key));
  if (!o.pubs.some((p) => fingerprint(p) === fp)) throw new Error('the guard key is not one of the public keys; refusing to start');
  if (fingerprint(o.pubs[0]!) !== fingerprint(o.pins.guardPub)) throw new Error('the first public key is not the pinned install key; refusing to start');
  const info = loadWatchInfo(o.pins.work);
  const ctx: DaemonContext = {
    ...o,
    watch: o.watch ?? fsWatch,
    log: o.log ?? ((l) => console.error(l)),
    push: o.push ?? pushSigned,
    takeFile: o.takeFile ?? takeFile,
    git: o.git ?? gitGuard,
    statusKeep: o.statusKeep ?? STATUS_KEEP,
    tickMs: o.tickMs ?? TICK_MS,
    st: {
      started: false,
      watch: info.state,
      persisted: '',
      saveFailed: false,
      corrupt: info.corrupt,
      rawExcursions: info.raw,
      dead: false,
      inboxPass: false,
      forcedAlarm: false,
      silent: null,
      mark: null,
      inboxMoved: false,
      secondSaid: null,
      secondAt: null,
      broken: null,
      waiting: new Map(),
      skipped: new Set(),
      pushing: null,
      pushAgain: false,
      lastStatus: null,
      lastLedger: null,
      last: null,
      alarmSeen: new Set(),
      returnWindow: null,
    },
  };
  const chain = readChain(o.ledgerPath, o.pubs);
  if (chain.ok && chain.lines.length > 0) {
    try {
      checkKey(ctx, chain.lines);
    } catch (e) {
      throw new Error((e as Error).message.replace('refusing to go on', 'refusing to start'));
    }
  }
  return ctx;
}

function removeMatching(dir: string, test: (name: string) => boolean): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names) if (test(n)) rmSync(join(dir, n), { recursive: true, force: true });
}

/** The highest `excursions` of the newest status line in the outbox that verifies under a known key. */
function newestVerifiedExcursions(ctx: DaemonContext): number {
  let names: string[];
  try {
    names = readdirSync(ctx.pins.outbox)
      .filter((n) => STATUS_FILE.test(n))
      .sort((a, b) => Number(STATUS_FILE.exec(b)![1]) - Number(STATUS_FILE.exec(a)![1]))
      .slice(0, SCAN_STATUS);
  } catch {
    return 0;
  }
  for (const n of names) {
    try {
      const f = JSON.parse(readPlain(join(ctx.pins.outbox, n), 64 * 1024).toString('utf8')) as { line?: unknown; sig?: unknown };
      if (!Array.isArray(f.line) || f.line[0] !== 'guard-status' || typeof f.sig !== 'string') continue;
      const line = f.line as unknown[];
      if (!ctx.pubs.some((p) => verifyBytes(p, line, f.sig as string))) continue;
      if (isCount(line[8])) return line[8];
    } catch {
      // not a status line: look at the next one
    }
  }
  return 0;
}

/** A git call that ended with no exit status (a timeout, or no process): it says nothing about the repository. */
class NoAnswer extends Error {}

const hasStatus = (e: unknown): boolean => typeof (e as { status?: unknown }).status === 'number';

/** Whether a branch is main written in other letters. */
const isSecondName = (name: string): boolean => name !== 'refs/heads/main' && name.toLowerCase() === 'refs/heads/main';

/** What went wrong with a git call, in one line and without its command line. */
function gitWhy(e: unknown): string {
  const x = e as { code?: unknown; signal?: unknown; status?: unknown; stderr?: unknown };
  if (typeof x.code === 'string') return x.code;
  if (typeof x.signal === 'string') return x.signal;
  if (typeof x.status !== 'number') return message(e).split('\n')[0]!;
  const said = String(x.stderr ?? '').trim().split('\n')[0]!;
  return `exit ${x.status}${said === '' ? '' : `: ${said}`}`;
}

/**
 * What the files that say where main is look like. The same answer as when main was last found right means that
 * nothing has moved, and no git need be started before a push. Null when one cannot be looked at.
 */
function markOf(ctx: DaemonContext, head: string): string | null {
  const parts = [head];
  for (const p of [['refs', 'heads', 'main'], ['refs', 'heads'], ['packed-refs']]) {
    try {
      const s = lstatSync(join(ctx.guardRepo, ...p), { bigint: true });
      parts.push(`${s.ino} ${s.size} ${s.mtimeNs} ${s.ctimeNs}`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return null;
      parts.push('none');
    }
  }
  return parts.join('\n');
}

/**
 * Git gave no answer before a push, in a try that began at `began`. It is said when the silence starts, and once more
 * when it has lasted. A clock that went back starts the count anew.
 */
function unanswered(ctx: DaemonContext, why: string, began: number): void {
  const now = ctx.now();
  const s = ctx.st.silent;
  if (s === null) {
    ctx.st.silent = { since: began, saidAgain: false };
    ctx.log(`main of the guard repository could not be read before the push: ${why}; nothing is pushed`);
  } else if (began < s.since) {
    s.since = began;
    s.saidAgain = false;
  } else if (!s.saidAgain && now - s.since >= UNANSWERED_MS) {
    s.saidAgain = true;
    ctx.log(`main of the guard repository could not be read since ${new Date(s.since).toISOString()}; nothing was pushed in that time`);
  }
}

/**
 * main of the guard repository must be the ledger head, by the one rule for main: a half-done landing can leave it
 * wrong, and so can a hand. Gives true when it is the head, or was just put there. It is only ever written towards the
 * head, and with no old value, since a main that does not read has none to compare; the guard is the only writer here
 * and this is one synchronous step. Of those mains git writes over a symbolic one and one at a commit that is not
 * there; an empty or junk main file it refuses to write, which ends in the alarm. Beside a second name of main that
 * names something (a dangling symbolic Main is not listed) nothing is written at all: on a disk that ignores case the
 * write could land in that branch's file and lose its commit. When it cannot be done the watch is in alarm for good.
 * Git giving no answer, or failing even to list main, is no such verdict before a push: that push is left out and the
 * next one asks again. Before a push nothing is asked while the branch files stand as they did when main was found
 * right. What that look misses is still not pushed, since the push compares main with the ledger itself, and its refusal
 * or failure drops the mark.
 */
function reconcile(ctx: DaemonContext, lines: LedgerLine[], beforePush = false): boolean {
  if (ctx.st.forcedAlarm) return false;
  const head = headLine(lines).new;
  // Taken before git looks: a change while it looks must not pass for seen.
  const mark = markOf(ctx, head);
  if (beforePush && mark !== null && mark === ctx.st.mark) return true;
  ctx.st.mark = null;
  const began = ctx.now();
  // What the line of the alarm says when the rule was given more than main.
  let also = '';
  const g = (args: string[]): string => {
    try {
      return ctx.git(ctx.guardRepo, args, { work: ctx.pins.work });
    } catch (e) {
      if (e instanceof GuardCwdLost || hasStatus(e)) throw e;
      throw new NoAnswer(gitWhy(e));
    }
  };
  const read = (): 'head' | 'other' | 'second' => {
    try {
      return commitOfMain(g) === head ? 'head' : 'other';
    } catch (e) {
      if (e instanceof GuardCwdLost || e instanceof NoAnswer) throw e;
      // What is not git's own failure is the rule saying that main is not to be taken.
      if (!hasStatus(e)) {
        if (!(e instanceof NotMain)) return 'other';
        const names = e.listed.split('\n').filter((l) => l !== '').map((l) => l.split(' ')[2]!);
        also = names.length > 1 ? `; it lists ${names.filter((n) => n !== 'refs/heads/main').join(', ')} as well` : '';
        return names.some(isSecondName) ? 'second' : 'other';
      }
    }
    // The rule's list reads the object, which may not be there. The names alone need none.
    try {
      return g(['for-each-ref', '--ignore-case', '--format=%(refname)', 'refs/heads/main']).split('\n').some((n) => n !== '' && isSecondName(n)) ? 'second' : 'other';
    } catch (e) {
      if (e instanceof GuardCwdLost || e instanceof NoAnswer) throw e;
      throw new NoAnswer(gitWhy(e));
    }
  };
  const alarm = (line: string): boolean => {
    ctx.st.forcedAlarm = true;
    ctx.log(line);
    return false;
  };
  const lasting = 'alarm until the guard is started again';
  try {
    const found = read();
    let ok = found === 'head';
    if (found === 'other') {
      try {
        g(['cat-file', '-e', `${head}^{commit}`]);
      } catch (e) {
        if (e instanceof GuardCwdLost || e instanceof NoAnswer) throw e;
        ctx.st.silent = null;
        return alarm(`the ledger head commit is not in the guard repository; ${lasting}, nothing is appended`);
      }
      // Read before the write, so that the log can name what was left. The list also matches names below main's.
      const stood = g(['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads/main'])
        .split('\n')
        .find((l) => l.endsWith(' refs/heads/main'))
        ?.split(' ')[0];
      // The list leaves out a symbolic ref that leads to no commit, though something stood there.
      let ledTo: string | undefined;
      if (stood === undefined) {
        try {
          ledTo = g(['symbolic-ref', '-q', '--no-recurse', 'refs/heads/main']);
        } catch (e) {
          if (!hasStatus(e)) throw e;
        }
      }
      g(['update-ref', '--no-deref', 'refs/heads/main', head]);
      const was = stood !== undefined ? `it stood at ${stood}` : ledTo !== undefined ? `it was a symbolic ref to ${shown(Buffer.from(ledTo.trim()))}, which leads to no commit` : 'there was none';
      ctx.log(`main of the guard repository was put back to the ledger head; ${was}`);
      ok = read() === 'head';
    }
    ctx.st.silent = null;
    // Never a mark from after a write: the next push looks again.
    if (found === 'head') ctx.st.mark = mark;
    return ok || alarm(`the guard repository could not be reconciled: refs/heads/main cannot be put back${also}; ${lasting}`);
  } catch (e) {
    if (e instanceof GuardCwdLost) throw e;
    if (e instanceof NoAnswer && beforePush) {
      unanswered(ctx, e.message, began);
      return false;
    }
    return alarm(`the guard repository could not be reconciled: ${e instanceof NoAnswer ? e.message : gitWhy(e)}; ${lasting}`);
  }
}

/** Everything that runs once, when the ledger is first readable and before any request is looked at. */
function startUp(ctx: DaemonContext, lines: LedgerLine[]): void {
  const { pins, guardRepo } = ctx;
  mkdirSync(pins.work, { recursive: true });
  mkdirSync(pins.outbox, { recursive: true });
  // Leftovers of a pass that was cut short.
  removeMatching(pins.outbox, (n) => n.startsWith('.tmp-'));
  removeMatching(pins.work, (n) => n.startsWith('.tmp-') || n.startsWith('take-') || (n.startsWith('throwaway-') && n.endsWith('.git')));
  const g = (args: string[]) => gitGuard(guardRepo, args, { work: pins.work }).trim();
  try {
    for (const r of g(['for-each-ref', '--format=%(refname)', 'refs/guard-tmp/']).split('\n').filter((x) => x !== '')) g(['update-ref', '-d', r]);
  } catch (e) {
    ctx.log(`start-up: temporary refs could not be removed: ${message(e)}`);
  }
  reconcile(ctx, lines);
  const hl = headLine(lines);
  if (ctx.st.corrupt) {
    // The state file cannot be trusted: its window for this head is closed, and the excursions never go down.
    const w = ctx.st.watch;
    const used = new Set(w.behindUsed);
    used.delete(hl.seq);
    used.add(-(hl.seq + 1));
    ctx.st.watch = { excursions: Math.max(ctx.st.rawExcursions, newestVerifiedExcursions(ctx)) + 1, inAlarm: true, behindUsed: used, githubBehind: w.githubBehind };
    ctx.st.corrupt = false;
  }
  if (hl.kind === 'landing') {
    const name = `signed-${hl.new}.json`;
    let there = true;
    try {
      lstatSync(join(pins.outbox, name));
    } catch {
      there = false;
    }
    if (!there) {
      const line = ['guard-signed', pins.project, hl.seq, hl.old, hl.new];
      writeAtomic(pins.outbox, name, JSON.stringify({ line, sig: signBytes(ctx.key, line) }));
      rmSync(join(pins.outbox, `refused-${hl.new}.json`), { force: true });
    }
  }
}

// ---- the inbox ----

/** Whether an error from walking the inbox means it was swapped (which stays an alarm) or only could not be read. */
function swapped(e: unknown): boolean {
  return e instanceof WalkMoved || message(e).startsWith('symlink in path') || message(e).startsWith('not a folder');
}

function latchMoved(ctx: DaemonContext, why: string, latch: boolean): void {
  if (!ctx.st.inboxMoved && !ctx.st.inboxPass) ctx.log(`the inbox is not the pinned folder (${why}); alarm${latch ? '' : ' for this pass'}`);
  ctx.st.inboxPass = true;
  if (latch) ctx.st.inboxMoved = true;
}

function logOnce(ctx: DaemonContext, key: string, line: string): void {
  if (ctx.st.skipped.has(key)) return;
  ctx.st.skipped.add(key);
  ctx.log(line);
}

/** A signed refusal for a request that parses, unless that commit is already signed. One that does not parse goes to the landing handler. */
function refuseRequest(ctx: DaemonContext, requestPath: string, reason: 'bad-request' | 'io'): void {
  const req = parseRequest(readPlain(requestPath, REQUEST_CAP));
  if (req === null) {
    handleLanding(landingContext(ctx), requestPath, join(ctx.pins.work, 'take-none'));
    return;
  }
  try {
    lstatSync(join(ctx.pins.outbox, `signed-${req.new}.json`));
    return;
  } catch {
    // not signed: refuse
  }
  const line = ['guard-refused', ctx.pins.project, req.old, req.new, reason];
  writeAtomic(ctx.pins.outbox, `refused-${req.new}.json`, JSON.stringify({ line, sig: signBytes(ctx.key, line) }));
}

function landingContext(ctx: DaemonContext): LandingContext {
  return {
    pins: ctx.pins,
    key: ctx.key,
    pubs: ctx.pubs,
    ledgerPath: ctx.ledgerPath,
    guardRepo: ctx.guardRepo,
    outbox: ctx.pins.outbox,
    work: ctx.pins.work,
    now: ctx.now,
    watch: ctx.st.watch,
  };
}

/** After an io refusal main of the guard repository may be off the head: put it back. */
function reconcileNow(ctx: DaemonContext): void {
  const lines = readLedger(ctx);
  if (lines !== null) reconcile(ctx, lines);
}

/**
 * Takes each request with its bundle out of the inbox and hands them to the landing. Returns whether something was
 * signed, or null when the ledger could no longer be read (nothing more is written then).
 */
function processInbox(ctx: DaemonContext): boolean | null {
  const { pins, st } = ctx;
  let names: string[];
  try {
    closeSync(walkDir(pins.inbox, { dev: pins.inboxDev, ino: pins.inboxIno }));
    names = readdirSync(pins.inbox);
  } catch (e) {
    if (e instanceof GuardCwdLost) throw e;
    // A symlink or another folder is a swap and latches; a folder that is only missing or unreadable is not one.
    latchMoved(ctx, e instanceof WalkMoved ? 'moved' : message(e), swapped(e));
    return false;
  }
  const expect = { dev: pins.inboxDev, ino: pins.inboxIno };
  const present = new Set(names);
  let signed = false;
  for (const name of names.filter((n) => n.endsWith('.json') && !n.startsWith('.')).sort()) {
    const base = name.slice(0, -'.json'.length);
    const bundleName = `${base}.bundle`;
    if (!present.has(bundleName)) {
      // The bundle may still be arriving: the request waits 10 s of the clock from when it was first seen.
      const first = st.waiting.get(base) ?? ctx.now();
      st.waiting.set(base, first);
      if (ctx.now() - first < BUNDLE_WAIT_MS) continue;
    }
    st.waiting.delete(base);
    const req = ctx.takeFile(pins.inbox, expect, name, pins.work, REQUEST_CAP);
    if (!req.ok) {
      if (req.reason === 'moved') {
        latchMoved(ctx, 'a request moved while it was taken', true);
        return signed;
      }
      if (req.reason !== 'gone') logOnce(ctx, `${name}:${req.reason}`, `a request was left in the inbox: ${req.reason}`);
      continue;
    }
    let bundlePath = join(pins.work, 'take-none');
    let taken: string | null = null;
    try {
      if (present.has(bundleName)) {
        const b = ctx.takeFile(pins.inbox, expect, bundleName, pins.work, BUNDLE_CAP);
        if (b.ok) {
          bundlePath = b.path;
          taken = b.path;
        } else if (b.reason === 'moved') {
          latchMoved(ctx, 'a bundle moved while it was taken', true);
          return signed;
        } else if (b.reason !== 'gone') {
          logOnce(ctx, `${bundleName}:${b.reason}`, `a bundle was left in the inbox: ${b.reason}`);
        }
      } else {
        refuseRequest(ctx, req.path, 'bad-request');
        continue;
      }
      // A fresh reading of main is judged just before the landing, not the one from the start of the pass.
      const cur = readLedger(ctx);
      if (cur === null) return null;
      evaluate(ctx, cur, ctx.now());
      if (st.saveFailed) {
        refuseRequest(ctx, req.path, 'io');
        continue;
      }
      const r = handleLanding(landingContext(ctx), req.path, bundlePath);
      if ('signed' in r || 'signedButUnwritten' in r) signed = true;
      else if (r.refused === 'io') reconcileNow(ctx);
    } catch (e) {
      if (e instanceof GuardCwdLost) throw e;
      if (e instanceof WalkMoved) latchMoved(ctx, 'a folder moved during a landing', true);
      else {
        ctx.log(`a request could not be handled: ${message(e)}`);
        reconcileNow(ctx);
      }
    } finally {
      rmSync(req.path, { force: true });
      if (taken !== null) rmSync(taken, { force: true });
    }
  }
  for (const k of [...st.waiting.keys()]) if (!present.has(`${k}.json`)) st.waiting.delete(k);
  for (const k of [...st.skipped]) if (!present.has(k.slice(0, k.lastIndexOf(':')))) st.skipped.delete(k);
  return signed;
}

// ---- judging, status, copy ----

/**
 * Says a second name of main when it appears or its line changes, but one line a minute at most: the sessions choose the
 * names and can change them, or take them away and bring them back, on every pass. A line held back is said by a later
 * pass, since each pass asks again. A clock that went back holds nothing.
 */
function saySecond(ctx: DaemonContext, reading: MainReading, now: number): void {
  const st = ctx.st;
  if (reading.second === undefined) {
    st.secondSaid = null;
    return;
  }
  const line = secondNames(reading.second);
  if (line === st.secondSaid) return;
  if (st.secondAt !== null && now >= st.secondAt && now - st.secondAt < SECOND_EVERY_MS) return;
  ctx.log(line);
  st.secondSaid = line;
  st.secondAt = now;
}

function evaluate(ctx: DaemonContext, lines: LedgerLine[], now: number): { reading: MainReading; status: Status } {
  const reading = readMain(ctx.pins);
  saySecond(ctx, reading, now);
  const before = ctx.st.watch;
  let { state, status } = judge(before, reading, lines, now);
  if ((ctx.st.forcedAlarm || ctx.st.inboxMoved || ctx.st.inboxPass) && status !== 'alarm') {
    status = 'alarm';
    state = { ...state, inAlarm: true, excursions: before.inAlarm ? state.excursions : state.excursions + 1 };
  }
  ctx.st.watch = state;
  saveWatch(ctx);
  const st = ctx.st;
  if (status === 'alarm') {
    if (HEX40.test(reading.seen) && st.alarmSeen.size < SEEN_CAP) st.alarmSeen.add(reading.seen);
    st.returnWindow = null;
  } else if (before.inAlarm) {
    if (status === 'ok') st.returnWindow = { at: now, head: headLine(lines).new, seen: st.alarmSeen };
    st.alarmSeen = new Set();
  }
  return { reading, status };
}

// ---- restore notices and the returned line ----

type Notice = { project: string; from: string; to: string };

/** A notice as restore.ts writes it: exactly {kind:"restore", project, from, to, stray, time}. Null for anything else. */
function parseNotice(bytes: Buffer): Notice | null {
  let v: unknown;
  try {
    v = JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).sort().join(',') !== 'from,kind,project,stray,time,to' || o.kind !== 'restore') return null;
  if (typeof o.project !== 'string' || typeof o.from !== 'string' || typeof o.to !== 'string') return null;
  if (!HEX40.test(o.from) || !HEX40.test(o.to)) return null;
  return { project: o.project, from: o.from, to: o.to };
}

/** Appends `returned`: old is the stray hash, new the head, which must still be the ledger's head. */
function appendReturned(ctx: DaemonContext, from: string, head: string): void {
  const lines = readLedger(ctx);
  if (lines === null) return;
  if (headLine(lines).new !== head) {
    ctx.log('a restore notice came after the head moved on; no returned line');
    return;
  }
  const time = ctx.now();
  const last = lines[lines.length - 1]!;
  if (time < last.time) {
    ctx.log('the clock is earlier than the last ledger line; no returned line');
    return;
  }
  try {
    appendLine(ctx.ledgerPath, ctx.key, { seq: lines.length, prev: headOf(lines), project: ctx.pins.project, kind: 'returned', old: from, new: head, ids: [], time });
  } catch (e) {
    if (e instanceof GuardCwdLost) throw e;
    ctx.log(`the returned line could not be written: ${message(e)}`);
  }
}

/**
 * Takes the restore notices out of the inbox. While the alarm stands they wait. After the first ok that
 * ends an alarm, one notice whose `to` is the head and whose `from` the guard itself read during the alarm (or the
 * head, when only signs failed) writes one `returned` line. Every other notice is removed and logged.
 */
function takeNotices(ctx: DaemonContext): void {
  const { pins, st } = ctx;
  if (st.watch.inAlarm) return;
  const expect = { dev: pins.inboxDev, ino: pins.inboxIno };
  let names: string[];
  try {
    closeSync(walkDir(pins.inbox, expect));
    names = readdirSync(pins.inbox).filter((n) => NOTICE_FILE.test(n)).sort();
  } catch (e) {
    if (e instanceof GuardCwdLost) throw e;
    return;
  }
  const win = st.returnWindow !== null && ctx.now() - st.returnWindow.at <= RETURN_WINDOW_MS ? st.returnWindow : null;
  if (win === null) st.returnWindow = null;
  for (const name of names) {
    const t = ctx.takeFile(pins.inbox, expect, name, pins.work, NOTICE_CAP);
    if (!t.ok) {
      if (t.reason === 'moved') {
        latchMoved(ctx, 'a notice moved while it was taken', true);
        return;
      }
      if (t.reason !== 'gone') logOnce(ctx, `${name}:${t.reason}`, `a notice was left in the inbox: ${t.reason}`);
      continue;
    }
    try {
      if (win === null) {
        ctx.log('a restore notice came with no alarm before it; removed');
        continue;
      }
      if (st.returnWindow === null) {
        ctx.log('a further restore notice for a return already recorded; removed');
        continue;
      }
      const n = parseNotice(readPlain(t.path, NOTICE_CAP));
      if (n === null || n.project !== pins.project || n.to !== win.head || !(win.seen.has(n.from) || n.from === win.head)) {
        ctx.log('a restore notice does not match what the guard read; removed, no returned line');
        continue;
      }
      appendReturned(ctx, n.from, win.head);
      st.returnWindow = null;
    } finally {
      rmSync(t.path, { force: true });
    }
  }
}

function pruneStatus(ctx: DaemonContext): void {
  const files = readdirSync(ctx.pins.outbox)
    .map((n) => ({ n, t: STATUS_FILE.exec(n)?.[1] }))
    .filter((f): f is { n: string; t: string } => f.t !== undefined)
    .sort((a, b) => Number(a.t) - Number(b.t));
  for (const f of files.slice(0, Math.max(0, files.length - ctx.statusKeep))) unlinkSync(join(ctx.pins.outbox, f.n));
}

/** Only the newest `statusKeep` refused-* and signed-* files stay (by modification time). */
function pruneKinds(ctx: DaemonContext): void {
  let names: string[];
  try {
    names = readdirSync(ctx.pins.outbox);
  } catch {
    return;
  }
  for (const prefix of ['refused-', 'signed-']) {
    const mine = names.filter((n) => n.startsWith(prefix) && n.endsWith('.json'));
    if (mine.length <= ctx.statusKeep) continue;
    const dated = mine
      .map((n) => {
        try {
          return { n, t: lstatSync(join(ctx.pins.outbox, n)).mtimeMs };
        } catch {
          return { n, t: 0 };
        }
      })
      .sort((a, b) => a.t - b.t || (a.n < b.n ? -1 : 1));
    for (const f of dated.slice(0, dated.length - ctx.statusKeep)) rmSync(join(ctx.pins.outbox, f.n), { force: true });
  }
}

function writeOutputs(ctx: DaemonContext, lines: LedgerLine[], now: number, seen: { reading: MainReading; status: Status }): void {
  const { pins, st } = ctx;
  // inbox-moved is a sign of the status line only; it is not one of the main reader's signs.
  const reading: MainReading = st.inboxMoved || st.inboxPass ? { seen: seen.reading.seen, signs: [...seen.reading.signs, 'inbox-moved' as Sign] } : seen.reading;
  // seq is the last line's seq and head is the last non-key line's `new`: after a key line they come from different lines.
  const fields = statusFields(pins.project, now, seen.status, lines, reading, st.watch);
  const key = JSON.stringify(fields.filter((_, i) => i !== 2));
  if (st.lastStatus === null || st.lastStatus.key !== key || now - st.lastStatus.at >= STATUS_EVERY_MS) {
    try {
      mkdirSync(pins.outbox, { recursive: true });
      writeAtomic(pins.outbox, `status-${now}.json`, JSON.stringify({ line: fields, sig: signBytes(ctx.key, fields) }));
      st.lastStatus = { at: now, key };
      pruneStatus(ctx);
    } catch (e) {
      ctx.log(`the status line could not be written: ${message(e)}`);
    }
  }
  pruneKinds(ctx);
  try {
    const bytes = readFileSync(ctx.ledgerPath);
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (hash !== st.lastLedger) {
      writeAtomic(pins.outbox, 'ledger.jsonl', bytes);
      st.lastLedger = hash;
    }
  } catch (e) {
    ctx.log(`the ledger copy could not be written: ${message(e)}`);
  }
}

/** Keeps the number of ledger lines the remote lacks, and writes it out when it changes. */
function noteBehind(ctx: DaemonContext, behind: number): void {
  const { st } = ctx;
  if (behind === st.watch.githubBehind) return;
  // A ledger that cannot be read now means nothing is written, as in a pass.
  const lines = readLedger(ctx);
  if (lines === null) return;
  st.watch = { ...st.watch, githubBehind: behind };
  saveWatch(ctx);
  st.last = { lines };
  writeOutputs(ctx, lines, ctx.now(), evaluate(ctx, lines, ctx.now()));
}

function startPush(ctx: DaemonContext, signed: boolean): void {
  const { st } = ctx;
  if (st.pushing !== null) {
    if (signed) st.pushAgain = true;
    return;
  }
  // Right before each push, also the one that follows another: main is put right, or nothing is started.
  const head = readLedger(ctx);
  if (head === null) return;
  const alarmed = st.forcedAlarm;
  if (!reconcile(ctx, head, true)) {
    // An alarm that this look raised came after the pass wrote its status: that one no longer holds.
    if (!alarmed && st.forcedAlarm) {
      const now = ctx.now();
      writeOutputs(ctx, head, now, evaluate(ctx, head, now));
    }
    // No push, so nothing else would say that the remote is behind.
    try {
      noteBehind(ctx, unconfirmed(ctx.pins.work, head.length));
    } catch (e) {
      ctx.log(`the copy to the remote failed: ${message(e)}`);
    }
    return;
  }
  const copyCtx: CopyContext = { target: ctx.pins.target, guardRepo: ctx.guardRepo, ledgerPath: ctx.ledgerPath, work: ctx.pins.work };
  const run = async (): Promise<void> => {
    try {
      const r = await ctx.push(copyCtx, ctx.tokenFn);
      if (st.dead) return;
      if (r.error !== undefined) ctx.log(`the copy to the remote did not complete: ${r.error}`);
      // main may be off in a way the look at the files does not show: the next push asks git again.
      if (r.error === 'main-not-head' || r.error === 'push-failed') st.mark = null;
      noteBehind(ctx, r.behind);
    } catch (e) {
      // A failing copy never stops the signing. A push that throws tells neither where main is nor what the remote has.
      st.mark = null;
      if (!st.dead) {
        try {
          noteBehind(ctx, unconfirmed(ctx.pins.work, head.length));
        } catch (again) {
          ctx.log(`the copy to the remote failed: ${gitWhy(again)}`);
        }
      }
      ctx.log(`the copy to the remote failed: ${gitWhy(e)}`);
    }
  };
  st.pushing = run().finally(() => {
    st.pushing = null;
    if (st.pushAgain && !st.dead) {
      st.pushAgain = false;
      startPush(ctx, false);
    }
  });
}

/** Resolves when no push is in flight. For tests and for shutdown. */
export async function idle(ctx: DaemonContext): Promise<void> {
  while (ctx.st.pushing !== null) await ctx.st.pushing;
}

function readLedger(ctx: DaemonContext): LedgerLine[] | null {
  const chain = readChain(ctx.ledgerPath, ctx.pubs);
  const why = chain.ok ? (chain.lines.length === 0 ? 'empty' : null) : chain.why;
  if (why !== null) {
    if (ctx.st.broken !== why) ctx.log(`the ledger is not readable (${why}); nothing is written until it is`);
    ctx.st.broken = why;
    return null;
  }
  ctx.st.broken = null;
  return chain.ok ? chain.lines : null;
}

/**
 * One pass. With no readable ledger it logs once and returns, touching nothing. Otherwise: start-up work on the
 * first readable pass, judge main, take the inbox, judge again, write the status and the ledger copy, and start a
 * push when something was signed or on a tick. GuardCwdLost is rethrown.
 */
export async function runOnce(ctx: DaemonContext, reason: 'tick' | 'event' = 'tick'): Promise<void> {
  try {
    await pass(ctx, reason);
  } catch (e) {
    if (e instanceof GuardCwdLost) ctx.st.dead = true;
    throw e;
  }
}

async function pass(ctx: DaemonContext, reason: 'tick' | 'event'): Promise<void> {
  const st = ctx.st;
  st.inboxPass = false;
  let lines = readLedger(ctx);
  if (lines === null) return;
  checkKey(ctx, lines);
  if (!st.started) {
    startUp(ctx, lines);
    st.started = true;
  }
  evaluate(ctx, lines, ctx.now());
  const signed = processInbox(ctx);
  if (signed === null) return;
  takeNotices(ctx);
  const again = readLedger(ctx);
  if (again === null) return;
  lines = again;
  st.last = { lines };
  const now = ctx.now();
  writeOutputs(ctx, lines, now, evaluate(ctx, lines, now));
  if (signed || reason === 'tick') startPush(ctx, signed);
}

/**
 * Runs passes until `signal` aborts: at once, on any event under the sessions' `.git/refs/heads` and `.git`
 * (for packed-refs) or in the inbox, and on a tick. The watchers and the timer are closed on the way out.
 */
export async function runForever(ctx: DaemonContext, signal: AbortSignal): Promise<void> {
  process.chdir('/');
  // One waiter at a time; the one abort listener and the watchers' events wake it.
  let waiter: { done: () => void; onPoke: boolean } | null = null;
  let pending = false;
  const onAbort = () => waiter?.done();
  signal.addEventListener('abort', onAbort);
  const poke = () => {
    pending = true;
    if (waiter?.onPoke === true) waiter.done();
  };
  const waitFor = (ms: number, onPoke: boolean) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        waiter = null;
        resolve();
      }
      waiter = { done, onPoke };
    });
  const watchers: FSWatcher[] = [];
  for (const p of [join(ctx.pins.repo, '.git', 'refs', 'heads'), join(ctx.pins.repo, '.git'), ctx.pins.inbox]) {
    try {
      const w = ctx.watch(p, { persistent: false }, poke);
      w.on('error', (e) => ctx.log(`watching ${p} failed: ${message(e)}`));
      watchers.push(w);
    } catch (e) {
      ctx.log(`could not watch ${p}: ${message(e)}; the tick still runs`);
    }
  }
  const once = async (reason: 'tick' | 'event') => {
    try {
      await runOnce(ctx, reason);
    } catch (e) {
      if (e instanceof GuardCwdLost || e instanceof GuardFatal) throw e;
      ctx.log(`a pass failed: ${message(e)}`);
    }
  };
  try {
    // When the last tick pass ended, by a clock that does not jump: from its end, so that a pass longer than a tick is
    // not followed by the next at once.
    await once('tick');
    let ticked = performance.now();
    while (!signal.aborted) {
      if (!pending) await waitFor(Math.max(0, ticked + ctx.tickMs - performance.now()), true);
      if (signal.aborted) break;
      const woken = pending;
      if (woken) {
        // Events come in bursts (git writes several files): one pass after they settle. The tick is not delayed.
        await waitFor(DEBOUNCE_MS, false);
        if (signal.aborted) break;
      }
      pending = false;
      // A pass an event woke is a tick pass too once one is due, or events that keep coming would leave none.
      const reason = woken && performance.now() - ticked < ctx.tickMs ? 'event' : 'tick';
      await once(reason);
      if (reason === 'tick') ticked = performance.now();
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    for (const w of watchers) w.close();
    // A lost working folder ends the daemon at once: nothing is waited for.
    if (!ctx.st.dead) await idle(ctx);
  }
}
