import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as cp from 'node:child_process';
import { shown } from './row.ts';

export type Stat = { kind: 'file' | 'folder' | 'link' | 'other'; uid: number; gid: number; mode: number };

export type Seen<T> =
  | { ok: true; value: T }
  | { ok: false; why: 'absent' }
  | { ok: false; why: 'denied' | 'key file'; reason: string };

export type JobState =
  | { state: 'loaded' }
  | { state: 'not loaded' }
  | { state: 'cannot tell'; reason: string };

export type Who = { uid: number; gids: number[]; home: string; login: string };

export interface Probe {
  stat(path: string): Seen<Stat>;
  list(folder: string): Seen<string[]>;
  readText(path: string): Seen<string>;
  realpath(path: string): Seen<string>;
  launchJob(domain: string, label: string): JobState;
  user(): Who;
}

export type ProbeIo = {
  lstatSync: typeof fs.lstatSync;
  readdirSync: typeof fs.readdirSync;
  readFileSync: typeof fs.readFileSync;
  realpathSync: typeof fs.realpathSync;
  spawnSync: typeof cp.spawnSync;
};

const KEY_NAME = /^id_|\.(pem|key|p12|keychain|keychain-db)$/;
const MAX_READ = 1024 * 1024;

// The folders above a path, from / down, not the path itself.
export function ancestorsOf(p: string): string[] {
  const parts = path.resolve(p).split('/').filter((x) => x !== '');
  const out = ['/'];
  for (let i = 1; i < parts.length; i++) out.push('/' + parts.slice(0, i).join('/'));
  return parts.length === 0 ? [] : out;
}

function under(p: string, folder: string): boolean {
  return p === folder || p.startsWith(folder + '/');
}

// The disk ignores case by default, so the refusal does too.
export function isKeyPath(p: string, home: string): boolean {
  const abs = path.resolve(p).toLowerCase();
  const h = path.resolve(home).toLowerCase();
  if (under(abs, path.join(h, '.ssh'))) return true;
  if (under(abs, path.join(h, 'library', 'keychains'))) return true;
  return KEY_NAME.test(path.basename(abs));
}

export const KEY_REFUSAL = {
  ok: false,
  why: 'key file',
  reason: 'a key file, never read',
} as const;

function failure(e: unknown): { ok: false; why: 'absent' } | { ok: false; why: 'denied'; reason: string } {
  const err = e as { code?: string; message?: string };
  const message = err.message ?? String(e);
  if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return { ok: false, why: 'absent' };
  // System text is printed in rows, so it is escaped as a listed name is.
  if (err.code === 'EPERM' || err.code === 'EACCES') return { ok: false, why: 'denied', reason: shown(message) };
  return { ok: false, why: 'denied', reason: shown(`${err.code ?? 'error'}: ${message}`) };
}

function firstLine(...texts: string[]): string {
  for (const t of texts) {
    const line = t.split('\n').map((l) => l.trim()).find((l) => l !== '');
    if (line !== undefined) return shown(line);
  }
  return 'no reason given';
}

const NODE_IO: ProbeIo = {
  lstatSync: fs.lstatSync,
  readdirSync: fs.readdirSync,
  readFileSync: fs.readFileSync,
  realpathSync: fs.realpathSync,
  spawnSync: cp.spawnSync,
};

export function realProbe(io: ProbeIo = NODE_IO): Probe {
  const user = (): Who => ({
    uid: process.getuid?.() ?? -1,
    gids: process.getgroups?.() ?? [],
    home: os.userInfo().homedir,
    login: os.userInfo().username,
  });

  function guarded<T>(p: string, run: () => T): Seen<T> {
    if (isKeyPath(p, user().home)) return { ...KEY_REFUSAL };
    try {
      return { ok: true, value: run() };
    } catch (e) {
      return failure(e);
    }
  }

  // Looks first, never through a link; a refusal is a denial with a fixed reason.
  // The key refusal runs on the path as given, every folder above it is looked at from / down
  // (a link only root owns is passed, as the system's /tmp, /var and /etc are), and the key
  // refusal runs again on the real path. A swap between these looks and the read is a residual.
  function looked<T>(p: string, want: 'file' | 'folder', run: () => T): Seen<T> {
    if (isKeyPath(p, user().home)) return { ...KEY_REFUSAL };
    for (const above of ancestorsOf(p)) {
      const a = guarded(above, () => io.lstatSync(above) as fs.Stats);
      if (!a.ok) return a;
      if (a.value.isSymbolicLink() && a.value.uid !== 0) return { ok: false, why: 'denied', reason: 'a link, not followed' };
    }
    const real = guarded(p, () => io.realpathSync(p) as string);
    if (!real.ok) return real;
    if (isKeyPath(real.value, user().home)) return { ...KEY_REFUSAL };
    const st = guarded(p, () => io.lstatSync(p) as fs.Stats);
    if (!st.ok) return st;
    const s = st.value;
    if (s.isSymbolicLink()) return { ok: false, why: 'denied', reason: 'a link, not followed' };
    if (want === 'file') {
      if (!s.isFile()) return { ok: false, why: 'denied', reason: 'not a regular file' };
      if (s.size > MAX_READ) return { ok: false, why: 'denied', reason: 'larger than 1 MiB, not read' };
    }
    return guarded(p, run);
  }

  const NO_FOLLOW = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;

  function launchctl(args: string[]) {
    const r = io.spawnSync('/bin/launchctl', args, { encoding: 'utf8' });
    return {
      status: r.status,
      error: r.error,
      out: String(r.stdout ?? ''),
      err: String(r.stderr ?? ''),
    };
  }

  return {
    stat(p) {
      return guarded(p, () => {
        const st = io.lstatSync(p) as fs.Stats;
        const kind: Stat['kind'] = st.isSymbolicLink()
          ? 'link'
          : st.isDirectory()
            ? 'folder'
            : st.isFile()
              ? 'file'
              : 'other';
        return { kind, uid: st.uid, gid: st.gid, mode: st.mode & 0o7777 };
      });
    },
    realpath(p) {
      return guarded(p, () => io.realpathSync(p) as string);
    },
    list(folder) {
      return looked(folder, 'folder', () => io.readdirSync(folder, { encoding: 'utf8' }) as string[]);
    },
    readText(p) {
      return looked(p, 'file', () => io.readFileSync(p, { encoding: 'utf8', flag: NO_FOLLOW }) as string);
    },
    launchJob(domain, label) {
      const first = launchctl(['print', domain]);
      if (first.error !== undefined) return { state: 'cannot tell', reason: shown(first.error.message) };
      if (first.status !== 0) return { state: 'cannot tell', reason: firstLine(first.err, first.out) };
      const second = launchctl(['print', `${domain}/${label}`]);
      if (second.error !== undefined) return { state: 'cannot tell', reason: shown(second.error.message) };
      if (second.status === 0) return { state: 'loaded' };
      if ((second.out + second.err).includes('Could not find service')) return { state: 'not loaded' };
      return { state: 'cannot tell', reason: firstLine(second.err, second.out) };
    },
    user,
  };
}
