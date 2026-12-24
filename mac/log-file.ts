// A log in one file that stays small, by the rule of the courier's `append_log`: a file over the limit is moved to
// `<name>.1` before a line is added, never onto a link or a folder, and a link, a folder or anything but a plain file
// in the log's place is never written through, nor is a file that has a second name. The folder is not made.
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, renameSync, writeSync, type Stats } from 'node:fs';

const MAX_BYTES = 262_144;
// Where the file cannot be moved aside, no line is added past this: beyond the courier's rule, so that it ends growing.
const FULL_BYTES = 4 * MAX_BYTES;

// What is at a path, a link as itself; null for nothing.
function at(path: string): Stats | null {
  return lstatSync(path, { throwIfNoEntry: false }) ?? null;
}

function moveWhenLarge(path: string): void {
  const file = at(path);
  if (file === null || !file.isFile() || file.size <= MAX_BYTES) return;
  const old = at(`${path}.1`);
  if (old !== null && (old.isSymbolicLink() || old.isDirectory())) return;
  renameSync(path, `${path}.1`);
}

/** Adds the line, of mode 600. Never throws: a line that cannot be written is let go. */
export function appendLog(path: string, line: string): void {
  try {
    moveWhenLarge(path);
  } catch {
    // The line still goes to the file.
  }
  let fd: number | undefined;
  try {
    // O_NONBLOCK keeps a pipe from holding the open.
    fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    const st = fstatSync(fd);
    // A second name is another's way to the same file, whose words and mode are left as they are.
    if (!st.isFile() || st.nlink !== 1 || st.size > FULL_BYTES) return;
    fchmodSync(fd, 0o600);
    writeSync(fd, `${line}\n`);
  } catch {
    // Nothing to tell it to.
  } finally {
    try {
      if (fd !== undefined) closeSync(fd);
    } catch {
      // The same.
    }
  }
}
