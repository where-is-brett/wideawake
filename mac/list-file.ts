// Reading a machine list from its file: the checks every program of the Mac side makes first.
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';

// The list's text, or null when the file is refused.
export function readListFile(path: string): string | null {
  // Only a plain file of at most 65536 bytes is read, owned by root or the running user and writable by neither group nor other, as the
  // scripts read it; O_NONBLOCK keeps a FIFO from holding the open.
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 65536) return null;
    if ((st.uid !== 0 && st.uid !== process.getuid!()) || (st.mode & 0o022) !== 0) return null;
    return readFileSync(fd, 'utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
