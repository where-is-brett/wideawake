// `wideawake heavy`: proves each signed approval the courier delivered into spool/heavy, keeps a ledger of what it
// approved, and prints one line for each file. It reads only; no file in the spool is moved or removed.
// Loaded only by the `heavy` subcommand, never at start, because it reaches the heavy/ folder.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmdirSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { derToRaw, isP256Spki } from '../format/contract.js';
import { parseApproval, proveApproval } from '../heavy/proof.js';
import type { Approval, Pins } from '../heavy/proof.js';
import type { HeavyAction } from './registry.ts';
import { syncDir } from './spool.ts';

export interface HeavyRun {
  heavyOn: () => boolean;
  heavyGroup: (action: string, params: Record<string, string>) => string | null;
  HEAVY_ACTIONS: HeavyAction[];
  heavyText: (action: string, params: Record<string, string>, repo: string) => Promise<string[] | null>;
  heavyPins: (repo: string, from: string) => Promise<{ hostname: string; spki: string; project: string } | null>;
  project: string;
  repo: string;
  spool: string;
  now: Date;
  nowGiven: boolean;
}

const NAME_RE = /^[0-9A-Z]{26}\.json$/;
const MAX_FILE = 65_536;
const MAX_LEDGER = 1_048_576;
// The same form as GROUP_RE in heavy/proof.js, which does not export it.
const GROUP_RE = /^[A-Za-z0-9._#-]{1,128}$/;

// Every control character that could move, erase or reorder what a terminal shows is printed as text. The ranges
// are numbers, the same set as wideawake.ts's own list, so no invisible character is written in this file.
const UNSAFE_RANGES: [number, number][] = [[0x0, 0x8], [0xe, 0x1f], [0x7f, 0x9f], [0x61c, 0x61c], [0x200e, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069]];
const visible = (s: string): string => {
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    out += UNSAFE_RANGES.some(([a, b]) => cp >= a && cp <= b) ? `\\u{${cp.toString(16)}}` : ch;
  }
  return out;
};

const sha256 = async (bytes: Uint8Array): Promise<Uint8Array> => new Uint8Array(createHash('sha256').update(bytes).digest());

// The contract's key rule and strict DER form first, then the check; any throw is false.
const verifyDer = async (spki: Uint8Array, der: Uint8Array, message: Uint8Array): Promise<boolean> => {
  try {
    if (!(spki instanceof Uint8Array) || !(der instanceof Uint8Array) || !(message instanceof Uint8Array)) return false;
    if (!isP256Spki(spki) || derToRaw(der) === null) return false;
    const key = createPublicKey({ key: Buffer.from(spki), format: 'der', type: 'spki' });
    return verify('sha256', message, { key, dsaEncoding: 'der' }, der) === true;
  } catch {
    return false;
  }
};

// The ledger's ids and groups; null when it cannot be read as a ledger. Absent is empty.
function readLedger(path: string): { ids: Set<string>; groups: Set<string> } | null {
  const ids = new Set<string>();
  const groups = new Set<string>();
  let fd: number;
  try {
    // The state folder itself must be a folder, not a link: O_NOFOLLOW guards only the last part of the path.
    const dir = lstatSync(dirname(path));
    if (!dir.isDirectory()) return null;
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { ids, groups } : null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_LEDGER) return null;
    const text = readFileSync(fd, 'utf8');
    if (text === '') return { ids, groups };
    const lines = text.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    for (const line of lines) {
      const f = line.split(' ');
      if (f.length !== 3 || f.some((x) => x === '')) return null;
      ids.add(f[1]!);
      groups.add(f[2]!);
    }
    return { ids, groups };
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

function appendLedger(path: string, line: string): void {
  const state = dirname(path);
  try {
    mkdirSync(state, { mode: 0o700 });
    syncDir(dirname(state));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  if (!lstatSync(state).isDirectory()) throw new Error('state');
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  try {
    const bytes = Buffer.from(line, 'utf8');
    let done = 0;
    while (done < bytes.length) {
      const n = writeSync(fd, bytes, done, bytes.length - done);
      if (n <= 0) throw new Error('short write');
      done += n;
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  // The ledger file's own entry in the folder is made durable too.
  syncDir(state);
}

// The parsed JSON of one regular file of at most MAX_FILE bytes, or undefined when it is not that.
function readApprovalFile(path: string): unknown {
  try {
    if (!lstatSync(path).isFile()) return undefined;
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size > MAX_FILE) return undefined;
      return JSON.parse(readFileSync(fd, 'utf8'));
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

export async function runHeavy(o: HeavyRun): Promise<{ lines: string[]; code: number }> {
  const out: string[] = [];
  const done = (code: number) => ({
    lines: [...(o.nowGiven ? [`clock ${o.now.toISOString()} from --now`] : []), ...out.map((l) => (o.nowGiven ? `test-clock: ${l}` : l))].map(visible),
    code,
  });
  if (!o.heavyOn()) {
    out.push('refused all: heavy-off');
    return done(1);
  }
  // The run's own lock, taken before the ledger is read and held until the run ends: read, check and append of
  // one run are never mixed with another's. A lock left behind by a crash is removed by hand.
  const lock = join(o.spool, 'heavy.lock');
  try {
    mkdirSync(lock);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    out.push('another wideawake heavy run holds the lock; a lock left by a crash is removed by hand by the lead');
    return done(1);
  }
  try {
    return await locked(o, out, done);
  } finally {
    try {
      rmdirSync(lock);
    } catch {
      // already gone
    }
  }
}

async function locked(o: HeavyRun, out: string[], done: (code: number) => { lines: string[]; code: number }): Promise<{ lines: string[]; code: number }> {
  const ledgerPath = join(dirname(o.spool), 'state', 'heavy-ledger');
  const ledger = readLedger(ledgerPath);
  if (ledger === null) {
    out.push('refused all: ledger');
    return done(1);
  }
  const dir = join(o.spool, 'heavy');
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => NAME_RE.test(n)).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    names = [];
  }
  const ids = new Set(ledger.ids);
  const groups = new Set(ledger.groups);
  // A group the proof's own form would not take is no group: it is used, the same as a null one.
  const groupOf = (a: Approval): string => {
    const g = o.heavyGroup(a.action, { ...a.params });
    if (g === null || !GROUP_RE.test(g)) throw new Error('no group');
    return g;
  };
  let code = 0;
  for (const name of names) {
    // Each file is handled alone: a throw while handling it is that file's refusal, and the lines already made stay.
    let who = name;
    try {
      const raw = readApprovalFile(join(dir, name));
      const approval = raw === undefined ? null : parseApproval(raw);
      if (approval === null) {
        out.push(`refused ${name}: shape`);
        code = 1;
        continue;
      }
      who = approval.id;
      if (ids.has(approval.id)) {
        out.push(`already ${approval.id}`);
        continue;
      }
      const base = await o.heavyPins(o.repo, approval.from);
      if (base === null) {
        out.push(`refused ${approval.id}: signature`);
        code = 1;
        continue;
      }
      const pins: Pins = { ...base, actions: o.HEAVY_ACTIONS, only: null };
      const result = await proveApproval(approval, pins, {
        sha256,
        verifyDer,
        now: o.now.getTime(),
        expectedText: (a: Approval) => o.heavyText(a.action, { ...a.params }, o.repo),
        used: (a: Approval) => ids.has(a.id) || groups.has(groupOf(a)),
        own: () => true,
      });
      if (!result.ok) {
        out.push(`refused ${approval.id}: ${result.check}`);
        code = 1;
        continue;
      }
      const group = groupOf(approval);
      if (!o.nowGiven) appendLedger(ledgerPath, `${o.project} ${approval.id} ${group}\n`);
      ids.add(approval.id);
      groups.add(group);
      out.push(`approved ${group}: ${approval.text.join(' / ')} (signed ${approval.from})`);
    } catch (e) {
      // An adapter says by this name that the repository is a shallow clone. That holds for every file, so it is said once.
      if (e instanceof Error && e.name === 'ShallowRepository') {
        out.push('refused all: the repository is shallow, run git fetch --unshallow');
        return done(1);
      }
      out.push(`refused ${who}: failed`);
      code = 1;
    }
  }
  return done(code);
}
