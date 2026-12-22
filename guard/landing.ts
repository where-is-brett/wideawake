// The guard's handling of one landing request: check the bundle in the guard's own repository, check the commit
// against the signed ledger, then sign and append a line, or write a signed refusal. Every check runs before
// anything is written. The reason of a refusal is one of a few fixed words; git's own text is never passed on.
import { randomBytes, type KeyObject } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { gitGuard } from './git.ts';
import { appendLine, headOf, readChain, type LedgerLine } from './ledger.ts';
import type { Pins } from './pins.ts';
import { GuardCwdLost, readPlain, WalkMoved } from './safe-path.ts';
import { signBytes } from './sign.ts';
import { headLine, type WatchState } from './watch.ts';

export const REQUEST_CAP = 64 * 1024;
export const BUNDLE_CAP = 256 * 1024 * 1024;
export const HEADER_CAP = 64 * 1024;
/** The most prerequisites a bundle may list: old, and the points where merged pieces left main. */
export const PREREQ_CAP = 64;

export type Reason = 'alarm' | 'not-head' | 'already-signed' | 'bad-request' | 'bad-bundle' | 'not-descendant' | 'clock' | 'io';

export type LandingContext = {
  pins: Pins;
  key: KeyObject;
  pubs: KeyObject[];
  ledgerPath: string;
  /** The guard's own bare repository. */
  guardRepo: string;
  outbox: string;
  work: string;
  now: () => number;
  watch: WatchState;
  /** Test hooks: a throw simulates a failing ledger append or signature write. */
  hooks?: { beforeAppend?: () => void; beforeSignWrite?: () => void };
};

export type LandingRequest = { old: string; new: string };
/** `signedButUnwritten`: the ledger line exists, the signature file could not be written; a retry of the same request writes it. */
export type LandingResult = { signed: unknown[]; sig: string } | { refused: Reason } | { signedButUnwritten: true };

const HEX40 = /^[0-9a-f]{40}$/;

/** The request: exactly {"kind":"landing","old":<40 hex>,"new":<40 hex>}. Returns null for anything else. */
export function parseRequest(bytes: Buffer | string): LandingRequest | null {
  let v: unknown;
  try {
    v = JSON.parse(typeof bytes === 'string' ? bytes : bytes.toString('utf8'));
  } catch {
    return null;
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  const keys = Object.keys(v).sort();
  if (keys.join(',') !== 'kind,new,old') return null;
  const o = v as Record<string, unknown>;
  if (o.kind !== 'landing') return null;
  if (typeof o.old !== 'string' || !HEX40.test(o.old)) return null;
  if (typeof o.new !== 'string' || !HEX40.test(o.new)) return null;
  return { old: o.old, new: o.new };
}

/** Writes a file atomically: a temp file in the same folder, fsynced, renamed into place, then the folder fsynced. */
function writeAtomic(dir: string, name: string, text: string): void {
  const tmp = join(dir, `.tmp-${randomBytes(8).toString('hex')}`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
  try {
    const buf = Buffer.from(text, 'utf8');
    let off = 0;
    while (off < buf.length) off += writeSync(fd, buf, off);
    fsyncSync(fd);
  } catch (e) {
    closeSync(fd);
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to remove
    }
    throw e;
  }
  closeSync(fd);
  try {
    renameSync(tmp, join(dir, name));
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to remove
    }
    throw e;
  }
  const d = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    fsyncSync(d);
  } finally {
    closeSync(d);
  }
}

/** Writes outbox/refused-<new>.json, unless `nw` is not 40 hex (there is no name to use then). */
function refuse(ctx: LandingContext, old: string, nw: string, reason: Reason): LandingResult {
  if (HEX40.test(nw)) {
    try {
      mkdirSync(ctx.outbox, { recursive: true });
      const line = ['guard-refused', ctx.pins.project, HEX40.test(old) ? old : '', nw, reason];
      writeAtomic(ctx.outbox, `refused-${nw}.json`, JSON.stringify({ line, sig: signBytes(ctx.key, line) }));
    } catch (e) {
      if (e instanceof GuardCwdLost || e instanceof WalkMoved) throw e;
      // the refusal is still returned; the outbox could not take it
    }
  }
  return { refused: reason };
}

/**
 * Reads the first HEADER_CAP bytes of a plain file with the same checks as readPlain: no symlink, a regular file,
 * one link, the file the lstat saw, within the bundle cap.
 */
function readHead(path: string): Buffer {
  const before = lstatSync(path);
  if (before.isSymbolicLink()) throw new Error('refused: a symlink');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.dev !== before.dev || st.ino !== before.ino || st.size > BUNDLE_CAP) throw new Error('refused: not a plain file');
    const buf = Buffer.alloc(Math.min(HEADER_CAP, st.size));
    let n = 0;
    while (n < buf.length) {
      const r = readSync(fd, buf, n, buf.length - n, null);
      if (r === 0) break;
      n += r;
    }
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

/** The version-2 bundle header: its prerequisites (the `-` lines) and tips. Null when it is anything else. */
function parseHeader(data: Buffer): { prereqs: string[]; tips: string[] } | null {
  const end = data.indexOf('\n\n');
  if (end < 0) return null;
  const lines = data.subarray(0, end).toString('latin1').split('\n');
  if (lines[0] !== '# v2 git bundle') return null;
  const prereqs: string[] = [];
  const tips: string[] = [];
  for (const l of lines.slice(1)) {
    const p = /^-([0-9a-f]{40})(?: [^\n]*)?$/.exec(l);
    if (p?.[1] !== undefined) {
      prereqs.push(p[1]);
      continue;
    }
    const t = /^([0-9a-f]{40}) [^\n]+$/.exec(l);
    if (t?.[1] === undefined) return null;
    tips.push(t[1]);
  }
  return { prereqs, tips };
}

/**
 * The bundle checks, run in a throwaway repository under `work` that borrows the guard repository's objects, so a
 * refused bundle leaves nothing in the guard repository. Only a good bundle's `new` is fetched into it.
 * Returns a reason, or null when the bundle is good. Refs made in the guard repository are removed by the caller.
 */
function checkBundle(ctx: LandingContext, req: LandingRequest, bundlePath: string): Reason | null {
  let head: Buffer;
  try {
    head = readHead(bundlePath);
  } catch (e) {
    if (e instanceof GuardCwdLost || e instanceof WalkMoved) throw e;
    return 'bad-bundle';
  }
  const header = parseHeader(head);
  if (header === null) return 'bad-bundle';
  // old must be a prerequisite. A merge of a piece made from an earlier main also lists the commits where the piece
  // left main: each must already be in old's history in the guard repository, so the bundle adds nothing beside it.
  const prereqs = [...new Set(header.prereqs)];
  if (!prereqs.includes(req.old) || prereqs.length > PREREQ_CAP) return 'bad-bundle';
  if (!header.tips.includes(req.new)) return 'bad-bundle';
  for (const p of prereqs) {
    if (p === req.old) continue;
    try {
      gitGuard(ctx.guardRepo, ['merge-base', '--is-ancestor', p, req.old], { work: ctx.work });
    } catch {
      return 'bad-bundle';
    }
  }
  mkdirSync(ctx.work, { recursive: true });
  const tmp = join(ctx.work, `throwaway-${randomBytes(8).toString('hex')}.git`);
  const ref = `refs/guard-tmp/${req.new}`;
  try {
    mkdirSync(tmp, { mode: 0o700 });
    const inTmp = (args: string[]) => gitGuard(tmp, args, { work: ctx.work });
    inTmp(['init', '-q', '--bare']);
    mkdirSync(join(tmp, 'objects', 'info'), { recursive: true });
    writeFileSync(join(tmp, 'objects', 'info', 'alternates'), `${join(ctx.guardRepo, 'objects')}\n`);
    try {
      inTmp(['bundle', 'verify', bundlePath]);
      const heads = inTmp(['bundle', 'list-heads', bundlePath]);
      if (!heads.split('\n').some((l) => l.startsWith(`${req.new} `))) return 'bad-bundle';
      inTmp(['fetch', '--no-tags', '--no-write-fetch-head', bundlePath, `${req.new}:${ref}`]);
      if (inTmp(['cat-file', '-t', req.new]).trim() !== 'commit') return 'bad-bundle';
      inTmp(['fsck', '--connectivity-only', '--no-dangling']);
    } catch {
      return 'bad-bundle';
    }
    try {
      inTmp(['merge-base', '--is-ancestor', req.old, req.new]);
    } catch (e) {
      // exit 1 is "not an ancestor"; any other failure is not a verdict on the commit
      return (e as { status?: number }).status === 1 ? 'not-descendant' : 'bad-bundle';
    }
    try {
      gitGuard(ctx.guardRepo, ['fetch', '--no-tags', '--no-write-fetch-head', tmp, `${ref}:${ref}`], { work: ctx.work });
    } catch {
      return 'bad-bundle';
    }
    return null;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function dropTmpRefs(ctx: LandingContext): void {
  try {
    const refs = gitGuard(ctx.guardRepo, ['for-each-ref', '--format=%(refname)', 'refs/guard-tmp/'], { work: ctx.work });
    for (const r of refs.split('\n').filter((x) => x !== '')) {
      gitGuard(ctx.guardRepo, ['update-ref', '-d', r], { work: ctx.work });
    }
  } catch {
    // a ref that cannot be removed does no harm: it is never read, and the next landing tries again
  }
}

/** A request that does not parse, but names a new commit: it still gets a signed `bad-request` refusal. */
function salvage(bytes: Buffer): { old: string; new: string } | null {
  try {
    const v: unknown = JSON.parse(bytes.toString('utf8'));
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    if (typeof o.new !== 'string' || !HEX40.test(o.new)) return null;
    return { old: typeof o.old === 'string' && HEX40.test(o.old) ? o.old : '', new: o.new };
  } catch {
    return null;
  }
}

/**
 * Handles one landing. `requestPath` is the request file (read under its cap); `bundlePath` the bundle, already
 * taken into the guard's own work folder. Both must be absolute, and the bundle must stay in a folder only the
 * guard can write. Every check runs before anything is written. Then `main` of the guard repository moves, the
 * line is appended, and the signature is written to outbox/signed-<new>.json. From the append on, a refusal is
 * never written. A retry of the very request that made the head line writes the signature again.
 */
export function handleLanding(ctx: LandingContext, requestPath: string, bundlePath: string): LandingResult {
  if (!isAbsolute(requestPath) || !isAbsolute(bundlePath)) throw new Error('the request and bundle paths must be absolute');
  let bytes: Buffer | null = null;
  try {
    bytes = readPlain(requestPath, REQUEST_CAP);
  } catch (e) {
    if (e instanceof GuardCwdLost || e instanceof WalkMoved) throw e;
  }
  const req = bytes === null ? null : parseRequest(bytes);
  if (req === null) {
    const s = bytes === null ? null : salvage(bytes);
    return s === null ? { refused: 'bad-request' } : refuse(ctx, s.old, s.new, 'bad-request');
  }
  try {
    return land(ctx, req, bundlePath);
  } catch (e) {
    if (e instanceof GuardCwdLost || e instanceof WalkMoved) throw e;
    return refuse(ctx, req.old, req.new, 'io');
  }
}

/** Writes the signature file for a line already in the ledger, and removes any stale refusal for the same commit. */
function writeSigned(ctx: LandingContext, seq: number, req: LandingRequest): LandingResult {
  const fields = ['guard-signed', ctx.pins.project, seq, req.old, req.new];
  try {
    ctx.hooks?.beforeSignWrite?.();
    const sig = signBytes(ctx.key, fields);
    mkdirSync(ctx.outbox, { recursive: true });
    rmSync(join(ctx.outbox, `refused-${req.new}.json`), { force: true });
    writeAtomic(ctx.outbox, `signed-${req.new}.json`, JSON.stringify({ line: fields, sig }));
    return { signed: fields, sig };
  } catch (e) {
    if (e instanceof GuardCwdLost || e instanceof WalkMoved) throw e;
    return { signedButUnwritten: true };
  }
}

function land(ctx: LandingContext, req: LandingRequest, bundlePath: string): LandingResult {
  const chain = readChain(ctx.ledgerPath, ctx.pubs);
  if (!chain.ok) return refuse(ctx, req.old, req.new, 'io');
  const lines = chain.lines;
  const head = headLine(lines);
  // A retry of the request that made the head: sign again, check nothing more, write nothing to the ledger.
  if (head.kind === 'landing' && head.old === req.old && head.new === req.new) return writeSigned(ctx, head.seq, req);
  if (ctx.watch.inAlarm) return refuse(ctx, req.old, req.new, 'alarm');
  if (head.new !== req.old) return refuse(ctx, req.old, req.new, 'not-head');
  if (lines.some((l) => l.new === req.new)) return refuse(ctx, req.old, req.new, 'already-signed');
  const time = ctx.now();
  const last = lines[lines.length - 1];
  if (last !== undefined && time < last.time) return refuse(ctx, req.old, req.new, 'clock');
  let bad: Reason | null;
  try {
    bad = checkBundle(ctx, req, bundlePath);
  } finally {
    dropTmpRefs(ctx);
  }
  if (bad !== null) return refuse(ctx, req.old, req.new, bad);

  const line: LedgerLine = { seq: lines.length, prev: headOf(lines), project: ctx.pins.project, kind: 'landing', old: req.old, new: req.new, ids: [], time };
  gitGuard(ctx.guardRepo, ['update-ref', 'refs/heads/main', req.new, req.old], { work: ctx.work });
  try {
    ctx.hooks?.beforeAppend?.();
    appendLine(ctx.ledgerPath, ctx.key, line);
  } catch (e) {
    try {
      gitGuard(ctx.guardRepo, ['update-ref', 'refs/heads/main', req.old, req.new], { work: ctx.work });
    } catch {
      // the next landing finds main ahead of the ledger and refuses on io
    }
    if (e instanceof GuardCwdLost || e instanceof WalkMoved) throw e;
    return refuse(ctx, req.old, req.new, 'io');
  }
  return writeSigned(ctx, line.seq, req);
}
