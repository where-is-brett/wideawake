// Reads the sessions' repository `main` ref straight from the files, and the signs that the reading has been bent.
// No git is run and no relative path is used. It never throws: any unexpected error is `unreadable`.
// Intermediate symlinks under `.git` (for example `refs` or `refs/heads` being a link) are followed, as git follows
// them, so this reading and git's agree. Only the final file read is refused when it is a symlink. The residual:
// a link swapped in between the check and the read; the guard's later checks of the ref against git catch a mismatch.
// configBaseline entries are `<section>\t<trimmed line>`: the section name lowercased, with `.<subsection>` (as
// written) when there is one, a tab, then the line, for example `core\tbare = false`.
import { closeSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Pins } from './pins.ts';
import { WalkMoved, readPlain, walkDir } from './safe-path.ts';

export type Sign =
  | 'symbolic-ref'
  | 'packed-duplicate'
  | 'second-main'
  | 'bad-ref'
  | 'config'
  | 'replace'
  | 'grafts'
  | 'alternates'
  | 'reftable'
  | 'commondir'
  | 'shallow'
  | 'not-a-repo'
  | 'repo-moved'
  | 'unreadable';

/** `second` holds the full names of branches that are main in other letters; there is no key when there is none. */
export type MainReading = { seen: string | 'unreadable'; signs: Sign[]; second?: string[] };

const REF_CAP = 4 * 1024;
const PACKED_CAP = 16 * 1024 * 1024;
const CONFIG_CAP = 1024 * 1024;
const HEX40 = /^[0-9a-f]{40}$/;
const LOOSE = /^[0-9a-f]{40}\n$/;
const HEADER = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\](.*)$/;
const HEAD_OK = /^(?:ref: refs\/[^\s]+|[0-9a-f]{40})\n$/;
const MAIN = 'refs/heads/main';

/**
 * Whether a branch is main written in other letters: a disk that ignores case takes the two for one file. A packed ref
 * under `heads` written with a long s, which the disk folds and toLowerCase does not, gets no sign: git reads main
 * right beside it.
 */
export const isSecond = (ref: string): boolean => ref !== MAIN && ref.toLowerCase() === MAIN;

/** What is said about second names of main, with the one safe step. Few are named, so that they cannot fill the log. */
export const secondNames = (names: string[]): string => {
  const named = names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
  return `a second name of main in the project's repository: ${named}; landings are refused until it is gone. Run restore: it keeps the commit on a stray branch and moves the name aside. Do not delete it with git branch -D: on this disk that can delete main as well`;
};

/**
 * What the real path of the loose `main` says stands there: `main`, the full ref of a second name, or null when it is
 * gone since it was seen (git packing refs in between). The sessions can change the file while it is asked about, so
 * any answer that is not main in some letters is thrown. A linked `refs/heads` answers with its target, which says
 * nothing about how the folder is spelled: `heads` is taken then, as the read follows the link. So a link that is itself
 * spelled otherwise (`refs/Heads`) is not noticed.
 */
export function looseRef(realpath: () => string, headsLinked: boolean): string | null {
  let real: string;
  try {
    real = realpath();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  const parts = real.split('/');
  const ref = headsLinked ? `refs/heads/${parts.at(-1)}` : parts.slice(-3).join('/');
  if (ref === MAIN) return 'main';
  if (isSecond(ref)) return ref;
  throw new Error('the path of main answered with another name');
}

/**
 * What stands at the loose `main`, as looseRef gives it, or null when nothing answers to the path. No folder is listed:
 * the installed guard may only search them, and search is enough to ask for the real path. A link is given as `main`
 * without asking, since the answer would be its target; the read then refuses it. Where the disk heeds case, a `Main`
 * beside `main` is not seen here: git does not mix the two up there.
 */
function looseName(path: string): string | null {
  const st = lstatOrNull(path);
  if (st === null) return null;
  if (st.isSymbolicLink()) return 'main';
  return looseRef(() => realpathSync.native(path), lstatOrNull(dirname(path))?.isSymbolicLink() === true);
}

/** lstat that maps "not there" into null; anything else is an unexpected error. */
function lstatOrNull(path: string) {
  try {
    return lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/** Reads a plain file, or null when it is not there. A symlink or any other trouble throws. */
function readOrNull(path: string, cap: number): Buffer | null {
  if (lstatOrNull(path) === null) return null;
  return readPlain(path, cap);
}

const content = (line: string): string | null => {
  const t = line.trim();
  return t === '' || t.startsWith('#') || t.startsWith(';') ? null : t;
};

/**
 * True when `.git/config` has an `[extensions]` or `[core]` line outside the baseline, or any include section.
 * Git keeps parsing after a `]` on the same line, and treats a lone `\r` as a line break, so both fail closed.
 */
function configSign(gitDir: string, baseline: string[]): boolean {
  const data = readOrNull(join(gitDir, 'config'), CONFIG_CAP);
  if (data === null) return false;
  const text = data.toString('utf8');
  if (/\r(?!\n)/.test(text)) return true;
  let name = '';
  let watched = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const m = HEADER.exec(line);
    if (m !== null) {
      if (content(m[3]!) !== null) return true;
      const section = m[1]!.toLowerCase();
      const head = section.split('.')[0]!;
      if (head === 'include' || head === 'includeif') return true;
      name = m[2] === undefined ? section : `${section}.${m[2]}`;
      watched = head === 'core' || head === 'extensions';
      continue;
    }
    if (!watched) continue;
    const t = content(line);
    if (t !== null && !baseline.includes(`${name}\t${t}`)) return true;
  }
  return false;
}

/**
 * Git falls through to a parent repository unless HEAD is sane, `refs` and `objects` are real folders, and the
 * sessions' user (the owner) can use them: search on `.git`, `refs` and `objects`, read on HEAD. The guard reads
 * through its own ACL entry, so it checks the owner's mode bits itself. A deny ACL entry against the sessions' user
 * cannot be seen from Node: that is a known gap.
 */
function isRepo(gitDir: string): boolean {
  try {
    if ((lstatSync(gitDir).mode & 0o100) === 0) return false;
    const head = join(gitDir, 'HEAD');
    if ((lstatSync(head).mode & 0o400) === 0) return false;
    if (!HEAD_OK.test(readPlain(head, REF_CAP).toString('utf8'))) return false;
    for (const d of ['refs', 'objects']) {
      const st = lstatSync(join(gitDir, d));
      if (!st.isDirectory() || (st.mode & 0o100) === 0) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function replaceDirSign(gitDir: string): boolean {
  const dir = join(gitDir, 'refs', 'replace');
  const st = lstatOrNull(dir);
  if (st === null) return false;
  if (!st.isDirectory()) return true;
  return readdirSync(dir).length > 0;
}

export function readMain(p: Pins): MainReading {
  const unreadable: MainReading = { seen: 'unreadable', signs: ['unreadable'] };
  try {
    const gitDir = join(p.repo, '.git');
    const moved: MainReading = { seen: 'unreadable', signs: ['repo-moved'] };
    try {
      closeSync(walkDir(p.repo, { dev: p.repoDev, ino: p.repoIno }));
      // `.git` replaced by a gitfile or a symlink is a move: only a real folder with the pinned dev and ino stands.
      const g = lstatOrNull(gitDir);
      if (g === null || !g.isDirectory() || g.dev !== p.gitDev || g.ino !== p.gitIno) return moved;
      closeSync(walkDir(gitDir, { dev: p.gitDev, ino: p.gitIno }));
    } catch (e) {
      // Only a dev or ino mismatch is a move; any other failure (gone, no access) is just unreadable.
      return e instanceof WalkMoved ? moved : unreadable;
    }

    const signs = new Set<Sign>();
    if (!isRepo(gitDir)) return { seen: 'unreadable', signs: ['not-a-repo'] };
    if (configSign(gitDir, p.configBaseline)) signs.add('config');
    if (replaceDirSign(gitDir)) signs.add('replace');
    if (lstatOrNull(join(gitDir, 'info', 'grafts')) !== null) signs.add('grafts');
    if (lstatOrNull(join(gitDir, 'objects', 'info', 'alternates')) !== null) signs.add('alternates');
    if (lstatOrNull(join(gitDir, 'reftable')) !== null) signs.add('reftable');
    if (lstatOrNull(join(gitDir, 'shallow')) !== null) signs.add('shallow');
    if (lstatOrNull(join(gitDir, 'commondir')) !== null) signs.add('commondir');

    // A path answers for `Main` too, so what is there is asked for its own name.
    const loosePath = join(gitDir, 'refs', 'heads', 'main');
    const name = looseName(loosePath);
    const second = new Set<string>(name === null || name === 'main' ? [] : [name]);

    // packed-refs: `<hex40> <ref>`; `#` header lines and `^` peeled lines are skipped; any other shape is unreadable.
    let packedMain: string | null = null;
    const packed = readOrNull(join(gitDir, 'packed-refs'), PACKED_CAP);
    if (packed !== null) {
      let mains = 0;
      const text = packed.toString('utf8');
      if (text.includes('\r')) return unreadable;
      if (text !== '' && !text.endsWith('\n')) return unreadable;
      const sorted = /^# pack-refs with:.*\bsorted\b/.test(text);
      let prev: Buffer | null = null;
      for (const line of text.split('\n')) {
        if (line === '' || line.startsWith('#') || line.startsWith('^')) continue;
        const sha = line.slice(0, 40);
        if (line[40] !== ' ' || !HEX40.test(sha)) return unreadable;
        const ref = line.slice(41);
        const bytes = Buffer.from(ref);
        if (sorted && prev !== null && Buffer.compare(prev, bytes) > 0) return unreadable;
        prev = bytes;
        if (ref.startsWith('refs/replace/')) signs.add('replace');
        if (isSecond(ref)) second.add(ref);
        if (ref === MAIN) {
          mains += 1;
          packedMain = sha;
        }
      }
      if (mains > 1) signs.add('packed-duplicate');
    }

    // The loose ref wins over packed-refs; a reading that raised a ref sign has no `seen`.
    let seen: string | null = null;
    const loose = name === 'main' ? readOrNull(loosePath, REF_CAP) : null;
    if (loose !== null) {
      const text = loose.toString('utf8');
      if (LOOSE.test(text)) seen = text.slice(0, 40);
      else if (text.startsWith('ref: ')) signs.add('symbolic-ref');
      else signs.add('bad-ref');
    } else if (packedMain !== null) {
      seen = packedMain;
    } else if (!signs.has('not-a-repo')) {
      signs.add('unreadable');
    }
    if (signs.has('packed-duplicate') || signs.has('commondir') || signs.has('not-a-repo')) seen = null;
    if (second.size > 0) signs.add('second-main');
    return { seen: seen ?? 'unreadable', signs: [...signs].sort(), ...(second.size > 0 ? { second: [...second].sort() } : {}) };
  } catch {
    return unreadable;
  }
}
