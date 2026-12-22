import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { FINGERPRINT_RE, base64urlDecode, fingerprint, isP256Spki, siteDay } from '../format/contract.js';

const MAX = 4096;
const NO_KEY = 'no pending key: register first, then wait for the courier';
const LINK = 'pending-key.json is a link or cannot be read';
const NOT_KEY = 'pending-key.json is not a pending key';
const REFUSED = "refused: the fingerprint is not this key's";

/** `zone` is the adapter's time zone: the key file entry starts on the day in that zone. */
type Io = { spool: string; now: Date; zone: string; out: (s: string) => void; err: (s: string) => void };

// The file's text, or the refusal line: opened without following a link, a regular file of at most MAX bytes.
function readPending(path: string): { text: string } | { line: string } {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX) return { line: LINK };
    const buf = Buffer.alloc(MAX + 1);
    let n = 0;
    for (;;) {
      const got = readSync(fd, buf, n, MAX + 1 - n, null);
      if (got === 0) break;
      n += got;
    }
    if (n > MAX) return { line: LINK };
    return { text: buf.subarray(0, n).toString('utf8') };
  } catch (e) {
    return { line: (e as NodeJS.ErrnoException).code === 'ENOENT' ? NO_KEY : LINK };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function pendingKey(text: string): { spki: string; fingerprint: string } | undefined {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const names = Object.keys(v).sort();
  if (names.length !== 3 || names[0] !== 'at' || names[1] !== 'fingerprint' || names[2] !== 'spki') return undefined;
  const { spki, fingerprint: fp, at } = v as Record<string, unknown>;
  if (typeof spki !== 'string' || typeof fp !== 'string' || typeof at !== 'string') return undefined;
  if (spki.length !== 122 || !FINGERPRINT_RE.test(fp)) return undefined;
  const bytes = base64urlDecode(spki);
  if (bytes === null || !isP256Spki(bytes)) return undefined;
  return { spki, fingerprint: fp };
}

export async function answerKeyCommand(args: string[], io: Io): Promise<number> {
  if (args.length > 0) {
    io.err('usage: wideawake answer-key\n');
    return 2;
  }
  const read = readPending(join(io.spool, 'pending-key.json'));
  if ('line' in read) {
    io.err(`${read.line}\n`);
    return 1;
  }
  const key = pendingKey(read.text);
  if (key === undefined) {
    io.err(`${NOT_KEY}\n`);
    return 1;
  }
  const spkiBytes = base64urlDecode(key.spki)!;
  const own = await fingerprint(spkiBytes, async (b: Uint8Array) => createHash('sha256').update(b).digest());
  if (own !== key.fingerprint) {
    io.err(`${REFUSED}\n`);
    return 1;
  }
  const entry = JSON.stringify({ fingerprint: key.fingerprint, spki: key.spki, from: siteDay(io.now.getTime(), io.zone), until: null });
  io.out(`fingerprint: ${key.fingerprint}\nANSWER_KEY, to put as a secret (one line):\n[${entry}]\nkey file entry:\n${entry}\n`);
  return 0;
}
