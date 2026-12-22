import { randomBytes } from 'node:crypto';
import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

// WIDEAWAKE_SPOOL overrides; otherwise the loaded adapter's own default.
export function spoolDir(adapterDefault: string): string {
  const dir = process.env['WIDEAWAKE_SPOOL'] || adapterDefault;
  mkdirSync(dir, { recursive: true });
  return dir;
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
