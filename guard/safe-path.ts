// Safe path helpers for the guard: nothing is followed through a symlink, nothing but a plain file is read.
// Standing rule for guard code: no relative paths, and no child process started without an explicit `cwd`
// (takeFile changes the working folder while it runs, and the guard is one process).
// Node has no openat. walkDir is check-then-use, so it is only used where a swap cannot do harm (reading pins,
// checking the guard's own folders). takeFile, which deletes, does not resolve the folder's path after it is
// chosen: it changes into the folder once, checks that "." is the expected dev and ino, and from then on uses bare names.
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readSync, statSync, unlinkSync, writeSync, type Stats } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, sep } from 'node:path';

export type DevIno = { dev: number; ino: number };

/** A folder is not the one expected (dev or ino mismatch), or changed during the walk. */
export class WalkMoved extends Error {}

/** Opens a folder as an fd, after an lstat of every part from `/` down. Throws on a symlink or on a dev or ino mismatch. */
export function walkDir(path: string, expect?: DevIno): number {
  if (!path.startsWith(sep)) throw new Error('path must be absolute');
  const parts = path.split(sep).filter((p) => p !== '');
  if (parts.some((p) => p === '.' || p === '..')) throw new Error('path must be plain');
  let cur: string = sep;
  let last: Stats = lstatSync(cur);
  if (!last.isDirectory()) throw new Error('not a folder: /');
  for (const p of parts) {
    cur = join(cur, p);
    last = lstatSync(cur);
    if (last.isSymbolicLink()) throw new Error(`symlink in path: ${cur}`);
    if (!last.isDirectory()) throw new Error(`not a folder: ${cur}`);
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (st.dev !== last.dev || st.ino !== last.ino) throw new WalkMoved('folder changed during the walk');
    if (expect !== undefined && (st.dev !== expect.dev || st.ino !== expect.ino)) throw new WalkMoved('folder is not the one expected');
  } catch (e) {
    closeSync(fd);
    throw e;
  }
  return fd;
}

/**
 * takeFile could not put the process back in the working folder it started in, so the process may be left inside
 * a folder the sessions can write to. It is the one error that escapes takeFile. The daemon must exit on it
 * (it runs with WorkingDirectory `/`, so a restart begins in a safe place).
 */
export class GuardCwdLost extends Error {}

export type Reason = 'moved' | 'not-plain' | 'too-big' | 'gone' | 'io';

class Refusal extends Error {
  reason: Reason;
  constructor(reason: Reason, message: string) {
    super(message);
    this.reason = reason;
  }
}

function classify(e: unknown): Reason {
  if (e instanceof Refusal) return e.reason;
  const code = (e as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') return 'gone';
  if (code === 'ELOOP' || code === 'EMLINK' || code === 'EISDIR' || code === 'ENOTDIR') return 'not-plain';
  return 'io';
}

/** Opens a plain file for reading: no symlink, fstat agrees with lstat, regular, one link, within the cap. */
function openPlain(path: string, cap: number): { fd: number; st: Stats } {
  const before = lstatSync(path);
  if (before.isSymbolicLink()) throw new Refusal('not-plain', 'refused: a symlink');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Refusal('not-plain', 'refused: not a plain file');
    if (st.dev !== before.dev || st.ino !== before.ino) throw new Refusal('moved', 'refused: the file changed');
    if (st.nlink !== 1) throw new Refusal('not-plain', 'refused: more than one link');
    if (st.size > cap) throw new Refusal('too-big', 'refused: over the cap');
    return { fd, st };
  } catch (e) {
    closeSync(fd);
    throw e;
  }
}

/** Reads from the fd's position to its end, refusing as soon as more than `cap` bytes have come. */
function readCapped(fd: number, cap: number, sink: (b: Buffer) => void): void {
  const buf = Buffer.alloc(65536);
  let total = 0;
  for (;;) {
    const n = readSync(fd, buf, 0, buf.length, null);
    if (n === 0) return;
    total += n;
    if (total > cap) throw new Refusal('too-big', 'refused: over the cap');
    sink(Buffer.from(buf.subarray(0, n)));
  }
}

export type ReadOptions = { afterOpen?: () => void };

/** Reads a plain file whole, and returns the fstat of the fd that was read. */
export function readPlainStat(path: string, cap: number, opts: ReadOptions = {}): { data: Buffer; st: Stats } {
  const { fd, st } = openPlain(path, cap);
  try {
    opts.afterOpen?.();
    const chunks: Buffer[] = [];
    readCapped(fd, cap, (b) => chunks.push(b));
    return { data: Buffer.concat(chunks), st };
  } finally {
    closeSync(fd);
  }
}

/** Reads a plain file whole. Refuses a symlink, a non-regular file, a hard link and a file over the cap. */
export function readPlain(path: string, cap: number, opts: ReadOptions = {}): Buffer {
  return readPlainStat(path, cap, opts).data;
}

export type TakeOptions = { afterOpen?: () => void; afterCopy?: () => void; beforeUnlink?: () => void };
export type TakeResult = { ok: true; path: string } | { ok: false; reason: Reason };

function fsyncFolder(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Moves a file out of a folder the sessions can write to, which they can also swap for a symlink.
 * The guard is one process, so it changes into `dirPath` once and checks that "." is the folder `expect`.
 * From then on every name it uses is bare and resolves against the folder it entered: the file is opened,
 * copied (into `intoDir`, under a fresh random name, fsynced) and unlinked by its bare name. "." is checked
 * again before the unlink. The residual: a swap between the chdir and the first check of "." is caught by
 * that check ('moved'); a swap after the chdir redirects nothing, because relative names resolve against the
 * folder that was opened. Any refusal deletes the copy and leaves the original. `moved` means a dev or ino
 * mismatch, which the daemon treats as an alarm. `afterOpen`, `afterCopy` and `beforeUnlink` are test hooks.
 * The process changes its working folder, so it cannot run in a worker thread.
 */
export function takeFile(dirPath: string, expect: DevIno, name: string, intoDir: string, cap: number, opts: TakeOptions = {}): TakeResult {
  if (name === '' || name === '.' || name === '..' || name.includes(sep) || name.includes('\0')) return { ok: false, reason: 'not-plain' };
  let origin: string;
  let originId: DevIno;
  try {
    origin = process.cwd();
    const s = statSync('.');
    originId = { dev: s.dev, ino: s.ino };
  } catch {
    return { ok: false, reason: 'io' };
  }
  let copy: string | null = null;
  let src = -1;
  const sameFolder = () => {
    const s = statSync('.');
    if (s.dev !== expect.dev || s.ino !== expect.ino) throw new Refusal('moved', 'refused: not the expected folder');
  };
  try {
    closeSync(walkDir(intoDir));
    process.chdir(dirPath);
    sameFolder();
    const opened = openPlain(name, cap);
    src = opened.fd;
    opts.afterOpen?.();
    const target = join(intoDir, `take-${randomBytes(16).toString('hex')}`);
    const out = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    copy = target;
    try {
      readCapped(src, cap, (b) => {
        let off = 0;
        while (off < b.length) off += writeSync(out, b, off, b.length - off);
      });
      fsyncSync(out);
    } finally {
      closeSync(out);
    }
    fsyncFolder(intoDir);
    opts.afterCopy?.();
    sameFolder();
    const now = lstatSync(name);
    if (now.isSymbolicLink() || now.dev !== opened.st.dev || now.ino !== opened.st.ino) throw new Refusal('moved', 'refused: the file was replaced');
    opts.beforeUnlink?.();
    unlinkSync(name);
    return { ok: true, path: copy };
  } catch (e) {
    if (copy !== null) {
      try {
        unlinkSync(copy);
      } catch {
        // never created, or already gone
      }
    }
    return { ok: false, reason: classify(e) };
  } finally {
    if (src >= 0) closeSync(src);
    let back = false;
    try {
      process.chdir(origin);
      const now = statSync('.');
      back = now.dev === originId.dev && now.ino === originId.ino;
    } catch {
      back = false;
    }
    if (!back) throw new GuardCwdLost('the guard could not return to its working folder');
  }
}
