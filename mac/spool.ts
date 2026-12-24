import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { folderWasNamed, projectFolder } from './registry.ts';
import { Refused, visibleLine } from './shown.ts';

// WIDEAWAKE_SPOOL overrides; otherwise the loaded adapter's own default.
export function spoolDir(adapterDefault: string): string {
  const dir = process.env['WIDEAWAKE_SPOOL'] || adapterDefault;
  makeFolder(dir);
  // This repository serves its own adapters only; two installed projects can give one adapter folder name.
  if (folderWasNamed()) ownSpool(dir, checkoutFolder(projectFolder()));
  return dir;
}

const OWNER = 'project-folder.json';
const codeOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;

// The installed command says it in one line; this repository's own lets the error through as it is.
const cannotWrite = (path: string, e: unknown): unknown =>
  folderWasNamed() ? new Refused(`wideawake: cannot write ${visibleLine(path)}: ${codeOf(e) ?? visibleLine((e as Error).message)}`) : e;

/** The spool or a folder in it. */
export function makeFolder(dir: string, mode?: number): void {
  try {
    mkdirSync(dir, { recursive: true, ...(mode === undefined ? {} : { mode }) });
  } catch (e) {
    throw cannotWrite(dir, e);
  }
}

/** writeAtomic, for a command that has nothing of its own to say when it fails. */
export function writeSpool(path: string, text: string): void {
  try {
    writeAtomic(path, text);
  } catch (e) {
    throw cannotWrite(path, e);
  }
}

// The first use of a spool writes the project's folder into it; a use from another folder stops, before one project's
// answers reach the other's sessions. This guards against a mix-up of two names, not against a session that means harm:
// whoever can write the spool can write this file too.
function ownSpool(dir: string, folder: string): void {
  const file = join(dir, OWNER);
  let owner = ownerIn(file);
  if (owner === undefined) {
    // Written whole beside it, then given its name only if nothing has it: of two first uses at once one wins, and both read that one.
    const whole = join(dir, `.${OWNER}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
    const text = `${JSON.stringify({ folder })}\n`;
    const once = { mode: 0o600, flag: 'wx' } as const;
    try {
      writeFileSync(whole, text, once);
      try {
        linkSync(whole, file);
      } catch (e) {
        if (codeOf(e) === 'EEXIST') throw e;
        // A disk without hard links: written in place, still only if nothing is there. A use in that very moment may
        // find it half written and stop; the next one goes on.
        try {
          writeFileSync(file, text, once);
        } catch (e2) {
          // Not there before, so this is our own half-written one.
          if (codeOf(e2) !== 'EEXIST') rmSync(file, { force: true });
          throw e2;
        }
      }
    } catch (e) {
      if (codeOf(e) !== 'EEXIST') throw cannotWrite(file, e);
    } finally {
      rmSync(whole, { force: true });
    }
    owner = ownerIn(file);
  }
  if (owner === folder) return;
  const shown = visibleLine(file);
  if (typeof owner !== 'string') throw new Refused(`wideawake: ${shown} does not say whose data folder this is; if no other project uses the folder, remove that file`);
  throw new Refused(
    `wideawake: the data folder ${visibleLine(dir)} belongs to the project in ${visibleLine(owner)}; give this project's adapter folder another name, or, if that project was moved here, remove ${shown}`,
  );
}

// The folder written down; undefined only when there is no such file, null when it is there and does not say.
function ownerIn(file: string): string | undefined | null {
  let fd: number | undefined;
  try {
    // No link is followed, and a pipe cannot make the open wait.
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 65_536) return null;
    const folder: unknown = (JSON.parse(readFileSync(fd, 'utf8')) as { folder?: unknown } | null)?.folder;
    return typeof folder === 'string' && isAbsolute(folder) ? folder : null;
  } catch (e) {
    return codeOf(e) === 'ENOENT' ? undefined : null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// A submodule's repository names its checkout in `core.worktree`, the only setting git writes under that name. Git puts
// a path with a sign of its own in it into quotes.
function checkoutNamed(config: string): string | undefined {
  if (!lstatSync(config, { throwIfNoEntry: false })?.isFile()) return undefined;
  const value = /^\s*worktree = (.+)$/m.exec(readFileSync(config, 'utf8'))?.[1];
  return value?.replace(/^"(.*)"$/, '$1').replace(/\\(["\\])/g, '$1');
}

// The folder a project counts by. A git worktree counts as the same folder in its main checkout, since its sessions
// work on the same project; anything else, a submodule too, counts as itself. A repository kept apart from its checkout
// (`git init --separate-git-dir`) does not say where that is: its worktrees count as one folder, its checkout as another.
export function checkoutFolder(folder: string): string {
  const real = realpathSync.native(folder);
  for (let top = real; ; top = dirname(top)) {
    const found = lstatSync(join(top, '.git'), { throwIfNoEntry: false });
    if (found === undefined) {
      if (dirname(top) === top) return real;
      continue;
    }
    if (!found.isFile()) return real;
    try {
      // A worktree's .git file names its own folder in the repository, and `commondir` there names the repository.
      const own = resolve(top, /^gitdir: (.+)\n?$/.exec(readFileSync(join(top, '.git'), 'utf8'))![1]!);
      const common = realpathSync.native(resolve(own, readFileSync(join(own, 'commondir'), 'utf8').trim()));
      const named = checkoutNamed(join(common, 'config.worktree')) ?? checkoutNamed(join(common, 'config'));
      const main = named !== undefined ? realpathSync.native(resolve(common, named)) : basename(common) === '.git' ? dirname(common) : common;
      return join(main, relative(top, real));
    } catch {
      return real;
    }
  }
}

// The one atomic writer: a fresh temp file in the same folder (O_EXCL|O_NOFOLLOW, mode 600), fsync, rename.
// Refuses when the destination is a link, so nothing is replaced or written through one.
export function writeAtomic(path: string, text: string, mode = 0o600): void {
  let st;
  try {
    st = lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  if (st?.isSymbolicLink()) throw new Error(`${basename(path)} is a link`);
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
    writeSync(fd, text);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, path);
  } catch (e) {
    if (fd !== undefined) closeSync(fd);
    rmSync(tmp, { force: true });
    throw e;
  }
}

// What an open file holds; null where that is more than `max` bytes. Never more than one byte above it is read, however
// much another program adds meanwhile.
export function readUpTo(fd: number, max: number): Buffer | null {
  const bytes = Buffer.allocUnsafe(max + 1);
  let size = 0;
  for (let got = 1; got > 0 && size <= max; size += got) got = readSync(fd, bytes, size, max + 1 - size, null);
  return size > max ? null : bytes.subarray(0, size);
}

// Makes the renames and creations in a folder durable: the folder itself is opened and fsynced.
// Throws when it cannot, so a caller can stop before it relies on what it wrote.
export function syncDir(dir: string): void {
  const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
