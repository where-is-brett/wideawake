// The guard's pins: root-owned files it trusts. A folder holding pins.json, guard-pub.pem (the install key) and,
// after each key change, guard-pub-2.pem, guard-pub-3.pem and so on: the trust anchor for every guard key.
// Strict mode demands each file be mode 0444 and owned by root, and the folder be mode 0555 and owned by root.
// Non-strict mode (tests) skips only the owner and mode checks; the symlink and plain-file checks always run.
// The owner and mode are read from the fstat of the very fd that is read.
import { type KeyObject, createPublicKey } from 'node:crypto';
import { closeSync, fstatSync, readdirSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { readPlainStat, walkDir } from './safe-path.ts';

export type Pins = {
  project: string;
  repo: string;
  repoDev: number;
  repoIno: number;
  gitDev: number;
  gitIno: number;
  inbox: string;
  inboxDev: number;
  inboxIno: number;
  outbox: string;
  work: string;
  /** The install key, guard-pub.pem: the same as guardPubs[0]. */
  guardPub: KeyObject;
  /** Every pinned guard public key, in order: guard-pub.pem, then guard-pub-2.pem, guard-pub-3.pem, ... */
  guardPubs: KeyObject[];
  target: { url: string; mainRef: 'refs/heads/main'; ledgerRef: 'refs/heads/guard/ledger'; appId: string; installationId: string };
  // Each entry is `<section lowercased[.subsection]>\t<trimmed line>`, as main-reader.ts reads it, e.g. `core\tbare = false`.
  configBaseline: string[];
};

const PINS_CAP = 64 * 1024;
const KEY_CAP = 4 * 1024;
const FIELDS = ['project', 'repo', 'repoDev', 'repoIno', 'gitDev', 'gitIno', 'inbox', 'inboxDev', 'inboxIno', 'outbox', 'work', 'target', 'configBaseline'];
const TARGET_FIELDS = ['url', 'mainRef', 'ledgerRef', 'appId', 'installationId'];
const PROJECT = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DIGITS = /^[0-9]+$/;
const PUBLIC_PEM = /^-----BEGIN PUBLIC KEY-----\r?\n([A-Za-z0-9+/=\r\n]+)-----END PUBLIC KEY-----\s*$/;

const str = (o: Record<string, unknown>, k: string): string => {
  const v = o[k];
  if (typeof v !== 'string' || v === '') throw new Error(`pins: ${k} must be a non-empty string`);
  return v;
};
const absPath = (o: Record<string, unknown>, k: string): string => {
  const v = str(o, k);
  if (!isAbsolute(v) || v.includes('\0')) throw new Error(`pins: ${k} must be an absolute path`);
  return v;
};
const num = (o: Record<string, unknown>, k: string): number => {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new Error(`pins: ${k} must be a non-negative integer`);
  return v;
};
const digits = (o: Record<string, unknown>, k: string): string => {
  const v = str(o, k);
  if (!DIGITS.test(v)) throw new Error(`pins: ${k} must be digits only`);
  return v;
};
const exact = (v: unknown, what: string, fields: string[]): Record<string, unknown> => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error(`pins: ${what} must be an object`);
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!fields.includes(k)) throw new Error(`pins: unknown field ${k}`);
  for (const k of fields) if (!(k in o)) throw new Error(`pins: missing field ${k}`);
  return o;
};

function checkOwned(what: string, mode: number, strict: boolean, rootUid: number, st: { uid: number; mode: number }): void {
  if (!strict) return;
  if (st.uid !== rootUid) throw new Error(`pins: ${what} is not owned by root`);
  if ((st.mode & 0o7777) !== mode) throw new Error(`pins: ${what} must be mode ${mode.toString(8)}`);
}

/** Exactly one PUBLIC KEY block, parsed as SPKI DER: a private key's PEM is never accepted. */
function parsePublicKey(pem: Buffer, name = 'guard-pub.pem'): KeyObject {
  const m = PUBLIC_PEM.exec(pem.toString('utf8'));
  if (m === null || m[1]!.includes('-----')) throw new Error(`pins: ${name} must hold exactly one PUBLIC KEY block`);
  let key: KeyObject;
  try {
    key = createPublicKey({ key: Buffer.from(m[1]!.replace(/\s+/g, ''), 'base64'), format: 'der', type: 'spki' });
  } catch {
    throw new Error(`pins: ${name} is not a public key`);
  }
  if (key.type !== 'public' || key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error(`pins: ${name} must be a P-256 public key`);
  }
  return key;
}

const LATER_KEY = /^guard-pub-([2-9]|[1-9][0-9]+)\.pem$/;

/**
 * The guard's public keys after the install key: guard-pub-2.pem, guard-pub-3.pem and so on, with no gap. Root
 * puts one there only on the owner's yes at the installer's prompt. Any other guard-pub-* name is refused.
 */
function laterKeyNames(dir: string): string[] {
  const numbers: number[] = [];
  for (const n of readdirSync(dir)) {
    if (!n.startsWith('guard-pub') || n === 'guard-pub.pem') continue;
    const m = LATER_KEY.exec(n);
    if (m === null) throw new Error(`pins: unknown key file ${n}`);
    numbers.push(Number(m[1]));
  }
  numbers.sort((a, b) => a - b);
  numbers.forEach((n, i) => {
    if (n !== i + 2) throw new Error(`pins: guard-pub-${i + 2}.pem is missing`);
  });
  return numbers.map((n) => `guard-pub-${n}.pem`);
}

/** Loads and checks the pins in `dir`. Throws on any problem; nothing is partly accepted. `rootUid` is for tests. */
export function loadPins(dir: string, opts: { strict: boolean; rootUid?: number }): Pins {
  const { strict } = opts;
  const rootUid = opts.rootUid ?? 0;
  const dfd = walkDir(dir);
  try {
    checkOwned(dir, 0o555, strict, rootUid, fstatSync(dfd));
  } finally {
    closeSync(dfd);
  }
  const pinsFile = readPlainStat(join(dir, 'pins.json'), PINS_CAP);
  checkOwned('pins.json', 0o444, strict, rootUid, pinsFile.st);
  const pubFile = readPlainStat(join(dir, 'guard-pub.pem'), KEY_CAP);
  checkOwned('guard-pub.pem', 0o444, strict, rootUid, pubFile.st);
  const guardPubs = [parsePublicKey(pubFile.data)];
  for (const name of laterKeyNames(dir)) {
    const f = readPlainStat(join(dir, name), KEY_CAP);
    checkOwned(name, 0o444, strict, rootUid, f.st);
    const k = parsePublicKey(f.data, name);
    const der = k.export({ type: 'spki', format: 'der' });
    if (guardPubs.some((p) => p.export({ type: 'spki', format: 'der' }).equals(der))) throw new Error(`pins: ${name} is a key pinned twice`);
    guardPubs.push(k);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(pinsFile.data.toString('utf8'));
  } catch {
    throw new Error('pins: pins.json is not JSON');
  }
  const o = exact(parsed, 'pins.json', FIELDS);
  const t = exact(o.target, 'target', TARGET_FIELDS);
  if (t.mainRef !== 'refs/heads/main') throw new Error('pins: target.mainRef must be refs/heads/main');
  if (t.ledgerRef !== 'refs/heads/guard/ledger') throw new Error('pins: target.ledgerRef must be refs/heads/guard/ledger');
  const url = str(t, 'url');
  let protocol: string;
  try {
    const u = new URL(url);
    protocol = u.protocol;
    if (u.username !== '' || u.password !== '') throw new Error('pins: target.url must have no username or password');
    if (u.search !== '' || u.hash !== '' || url.includes('?') || url.includes('#')) throw new Error('pins: target.url must have no query or fragment');
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('pins:')) throw e;
    throw new Error('pins: target.url is not a URL');
  }
  if (protocol !== 'https:' && !(protocol === 'file:' && !strict)) throw new Error('pins: target.url must be https');
  const base = o.configBaseline;
  if (!Array.isArray(base) || !base.every((l) => typeof l === 'string')) throw new Error('pins: configBaseline must be an array of strings');
  const project = str(o, 'project');
  if (!PROJECT.test(project)) throw new Error('pins: project is not a valid project name');
  return {
    project,
    repo: absPath(o, 'repo'),
    repoDev: num(o, 'repoDev'),
    repoIno: num(o, 'repoIno'),
    gitDev: num(o, 'gitDev'),
    gitIno: num(o, 'gitIno'),
    inbox: absPath(o, 'inbox'),
    inboxDev: num(o, 'inboxDev'),
    inboxIno: num(o, 'inboxIno'),
    outbox: absPath(o, 'outbox'),
    work: absPath(o, 'work'),
    guardPub: guardPubs[0]!,
    guardPubs,
    target: { url, mainRef: 'refs/heads/main', ledgerRef: 'refs/heads/guard/ledger', appId: digits(t, 'appId'), installationId: digits(t, 'installationId') },
    configBaseline: base as string[],
  };
}
