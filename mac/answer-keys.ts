// The answer keys of a project, read from the file on this Mac that only the administrator writes
// (mac/install/answer-keys-install). No option, setting or environment value names another place.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fingerprint, keyForDay } from '../format/contract.js';
import type { KeyFileEntry } from '../format/contract.js';

export type Keys = { keys: KeyFileEntry[] } | { refusal: string };

const MAX = 65536;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,19}$/;
const NOT_A_LIST = 'answer keys refused: not a key list';

const isLink = (p: string) => `answer keys refused: ${p} is a link`;
const changeable = (p: string) => `answer keys refused: ${p} can be changed by others`;
const unreadable = (p: string) => `answer keys refused: ${p} cannot be read`;
const changeableBy = (st: Stats, owner: number) => st.uid !== owner || (st.mode & 0o022) !== 0;

export async function keysOnThisMac(project: string): Promise<Keys> {
  if (!ID_RE.test(project)) return { refusal: "answer keys refused: the project's id is not one that can have a key file" };
  return readKeyFile(`/Library/Wideawake/${project}/answer-keys.json`, { from: '/', owner: 0 });
}

/** For tests only: `keysOnThisMac` alone says where the file lies and whose it must be. */
export async function readKeyFile(path: string, rule: { from: string; owner: number }): Promise<Keys> {
  const read = readOwned(path, rule);
  return 'refusal' in read ? read : keyList(read.text);
}

/**
 * The file's text, after every folder from `rule.from` down was judged. The folders are judged by name: one that
 * passes can be changed by its owner alone. The file is judged and read through the one descriptor.
 */
function readOwned(path: string, rule: { from: string; owner: number }): { text: string } | { refusal: string } {
  const missing = { refusal: `no answer keys on this Mac: ${path}` };
  const steps = relative(rule.from, path).split(sep);
  let at = rule.from;
  for (let i = 0; i < steps.length; i++) {
    let st: Stats;
    try {
      st = lstatSync(at);
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? missing : { refusal: unreadable(at) };
    }
    if (st.isSymbolicLink()) return { refusal: isLink(at) };
    if (changeableBy(st, rule.owner)) return { refusal: changeable(at) };
    if (!st.isDirectory()) return { refusal: unreadable(at) };
    at = join(at, steps[i]!);
  }

  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (changeableBy(st, rule.owner)) return { refusal: changeable(path) };
    if (!st.isFile() || st.size > MAX) return { refusal: unreadable(path) };
    const buf = Buffer.alloc(MAX + 1);
    let n = 0;
    for (;;) {
      const got = readSync(fd, buf, n, MAX + 1 - n, null);
      if (got === 0) break;
      n += got;
    }
    if (n > MAX) return { refusal: unreadable(path) };
    return { text: buf.subarray(0, n).toString('utf8') };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return missing;
    // What O_NOFOLLOW answers for a link.
    return { refusal: code === 'ELOOP' ? isLink(path) : unreadable(path) };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

async function keyList(text: string): Promise<Keys> {
  const no = { refusal: NOT_A_LIST };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return no;
  }
  if (!Array.isArray(value) || value.length === 0) return no;
  const keys: (KeyFileEntry & { fingerprint: string })[] = [];
  for (const e of value as unknown[]) {
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return no;
    if (Object.keys(e).sort().join() !== 'fingerprint,from,spki,until') return no;
    const { fingerprint: code, spki, from, until } = e as Record<string, unknown>;
    if (typeof code !== 'string' || typeof spki !== 'string' || typeof from !== 'string') return no;
    if (until !== null && typeof until !== 'string') return no;
    keys.push({ fingerprint: code, spki, from, until });
  }
  for (const key of keys) {
    // On its own first day each entry is the one in force, unless the list as a whole is no list.
    if (keyForDay(keys, key.from) === null) return no;
    const own = await fingerprint(Buffer.from(key.spki, 'base64url'), async (b: Uint8Array) => createHash('sha256').update(b).digest());
    if (own !== key.fingerprint) return no;
  }
  return { keys };
}
