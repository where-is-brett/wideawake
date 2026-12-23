// The guard's append-only signed ledger. One JSON object per line: {"line":[...],"sig":"..."}.
// The line is ["guard-ledger", seq, prev, project, kind, old, new, ids, time]; prev is the lowercase hex
// SHA-256 of the previous line's signed bytes, or 64 zeros for the first line.
import { createPublicKey, type KeyObject } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, ftruncateSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { fingerprint, hashFields, signBytes, verifyBytes } from './sign.ts';

export const KINDS = ['install', 'landing', 'returned', 'accepted', 'key'] as const;
export type Kind = (typeof KINDS)[number];

export type LedgerLine = { seq: number; prev: string; project: string; kind: Kind; old: string; new: string; ids: string[]; time: number };

export const GENESIS_PREV = '0'.repeat(64);

export function lineFields(l: LedgerLine): unknown[] {
  return ['guard-ledger', l.seq, l.prev, l.project, l.kind, l.old, l.new, l.ids, l.time];
}

/** The hash a next line must carry as its prev: that of the last line, or 64 zeros. */
export function headOf(lines: LedgerLine[]): string {
  const last = lines[lines.length - 1];
  return last === undefined ? GENESIS_PREV : hashFields(lineFields(last));
}

const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const PROJECT = /^[a-z0-9][a-z0-9-]{0,63}$/;

function parseLine(f: unknown): LedgerLine | 'shape' | 'kind' {
  if (!Array.isArray(f) || f.length !== 9 || f[0] !== 'guard-ledger') return 'shape';
  const [, seq, prev, project, kind, old, nw, ids, time] = f;
  if (!Number.isSafeInteger(seq) || (seq as number) < 0) return 'shape';
  if (typeof prev !== 'string' || !HEX64.test(prev)) return 'shape';
  if (typeof project !== 'string' || typeof old !== 'string' || typeof nw !== 'string') return 'shape';
  if (!Array.isArray(ids) || !ids.every((i) => typeof i === 'string')) return 'shape';
  if (!Number.isSafeInteger(time)) return 'shape';
  if (typeof kind !== 'string' || !(KINDS as readonly string[]).includes(kind)) return 'kind';
  return { seq: seq as number, prev, project, kind: kind as Kind, old, new: nw, ids: ids as string[], time: time as number };
}

/**
 * The field rules of a line that follows `before`. `inForce` is the fingerprint of the key in force,
 * or undefined when it is not known (then a key line's `old` is not checked).
 */
function fieldsOk(l: LedgerLine, before: LedgerLine[], inForce: string | undefined): boolean {
  if (!PROJECT.test(l.project)) return false;
  if (l.ids.length !== 0) return false;
  if (l.time < 0) return false;
  const last = before[before.length - 1];
  if (last !== undefined && l.time < last.time) return false;
  if ((l.seq === 0) !== (l.kind === 'install')) return false;
  switch (l.kind) {
    case 'install':
      return l.old === '' && HEX40.test(l.new);
    case 'key':
      return (inForce === undefined || l.old === inForce) && HEX64.test(l.new);
    default:
      return HEX40.test(l.old) && HEX40.test(l.new);
  }
}

export type Chain = { ok: true; lines: LedgerLine[] } | { ok: false; why: string };

/**
 * Walks the stored text. With pubs, signatures and key lines are checked as well; without, only the
 * stored form, the chain and the field rules are.
 */
function walk(text: string, pubs: KeyObject[] | undefined): Chain {
  if (text === '') return { ok: true, lines: [] };
  if (!text.endsWith('\n')) return { ok: false, why: 'torn' };
  const byFp = new Map((pubs ?? []).map((p) => [fingerprint(p), p] as const));
  let current: KeyObject | undefined = pubs?.[0];
  if (pubs !== undefined && current === undefined) return { ok: false, why: 'key' };
  const used = new Set(current === undefined ? [] : [fingerprint(current)]);
  const lines: LedgerLine[] = [];
  for (const raw of text.slice(0, -1).split('\n')) {
    let obj: unknown;
    try {
      obj = JSON.parse(raw);
    } catch {
      return { ok: false, why: 'shape' };
    }
    if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, why: 'shape' };
    const { line, sig, ...rest } = obj as Record<string, unknown>;
    if (Object.keys(rest).length > 0 || typeof sig !== 'string') return { ok: false, why: 'shape' };
    if (JSON.stringify({ line, sig }) !== raw) return { ok: false, why: 'canonical' };
    const l = parseLine(line);
    if (l === 'shape' || l === 'kind') return { ok: false, why: l };
    if (l.seq !== lines.length) return { ok: false, why: 'seq' };
    if (l.prev !== headOf(lines)) return { ok: false, why: 'chain' };
    if (!fieldsOk(l, lines, current === undefined ? undefined : fingerprint(current))) return { ok: false, why: 'field' };
    if (current !== undefined && l.kind === 'key') {
      // A key line names a pinned key that has not been in force before. It is signed by the key in force or, when
      // that key is lost, by the key it names: root pins a key only on the owner's yes, so the pin is the authority.
      const next = byFp.get(l.new);
      if (next === undefined || used.has(l.new)) return { ok: false, why: 'key' };
      if (!verifyBytes(current, lineFields(l), sig) && !verifyBytes(next, lineFields(l), sig)) return { ok: false, why: 'signature' };
      current = next;
      used.add(l.new);
    } else if (current !== undefined && !verifyBytes(current, lineFields(l), sig)) {
      return { ok: false, why: 'signature' };
    }
    lines.push(l);
  }
  return { ok: true, lines };
}

/**
 * The stored form, the chain and the field rules of a ledger's text, without signatures: for the push, which has no
 * public keys. The daemon checks the file with them just before, in the same synchronous step.
 */
export function chainOf(text: string): Chain {
  return walk(text, undefined);
}

function fsyncDir(path: string): void {
  const fd = openSync(path, constants.O_RDONLY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Appends one signed line, then fsyncs the file and its folder. The line must be valid and must follow the
 * existing lines (seq, prev, field rules); the file is created only for seq 0. Refuses a torn or unreadable
 * file. Nothing is written on a refusal, and a failed write leaves the file as it was. A key line's `old` must be
 * `opts.inForce`, the fingerprint of the key in force; by default the signer's (recovery signs with the new key).
 */
export function appendLine(path: string, key: KeyObject, l: LedgerLine, opts: { inForce?: string } = {}): void {
  const parsed = parseLine(lineFields(l));
  if (parsed === 'shape' || parsed === 'kind') throw new Error(`ledger line refused: ${parsed}`);
  const creating = l.seq === 0;
  const flags = constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK | (creating ? constants.O_CREAT | constants.O_EXCL : 0);
  const fd = openSync(path, flags, 0o600);
  let size = 0;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error('ledger is not a plain file');
    size = st.size;
    const chain = walk(readFileSync(fd, 'utf8'), undefined);
    if (!chain.ok) throw new Error(`ledger is unreadable: ${chain.why}`);
    if (l.seq !== chain.lines.length) throw new Error('ledger line refused: seq');
    if (l.prev !== headOf(chain.lines)) throw new Error('ledger line refused: chain');
    if (!fieldsOk(l, chain.lines, opts.inForce ?? fingerprint(createPublicKey(key)))) throw new Error('ledger line refused: field');
    const buf = Buffer.from(JSON.stringify({ line: lineFields(l), sig: signBytes(key, lineFields(l)) }) + '\n', 'utf8');
    try {
      let off = 0;
      while (off < buf.length) off += writeSync(fd, buf, off);
      fsyncSync(fd);
      fsyncDir(dirname(path));
    } catch (e) {
      try {
        ftruncateSync(fd, size);
        fsyncSync(fd);
        if (creating) unlinkSync(path);
      } catch {
        // the original failure is the one to report
      }
      throw e;
    }
  } catch (e) {
    if (creating && size === 0) {
      try {
        // a file this call created and refused to fill is not left behind
        if (fstatSync(fd).size === 0) unlinkSync(path);
      } catch {
        // already gone
      }
    }
    throw e;
  } finally {
    closeSync(fd);
  }
}

/**
 * Reads and verifies the whole chain. `pubs` is the pinned set, the install key first. Lines verify under pubs[0]
 * until a `key` line moves trust to the key in pubs whose fingerprint is that line's `new`. A key line is signed by
 * the key in force or by the key it names; one naming a fingerprint not in pubs, or a key that was in force
 * before, gives `key`.
 */
export function readChain(path: string, pubs: KeyObject[]): Chain {
  let text: string;
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!fstatSync(fd).isFile()) return { ok: false, why: 'not a plain file' };
      text = readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ELOOP' || code === 'EMLINK' || code === 'EISDIR') return { ok: false, why: 'not a plain file' };
    return { ok: false, why: 'unreadable' };
  }
  return walk(text, pubs);
}
