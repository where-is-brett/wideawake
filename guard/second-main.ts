// What `restore` does about a second name of main: a branch that is main written in other letters, which a disk that
// ignores case takes for main's own file. git never deletes one here. The commit of each is kept on a stray branch, and
// then its file is moved aside by the exact name the folder lists, or its line is cut out of packed-refs. What can be
// seen to be wrong is refused before anything moves. After that a step can still fail, or find that another process
// has changed a name in between: then restore refuses as well, and says what has moved by then.
// Also here: the file writes, the folder for what is moved and the stray branch, which `restore` shares with it.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, readSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { shown } from './head-objects.ts';
import { isSecond } from './main-reader.ts';
import { readPlain } from './safe-path.ts';

const MAIN = 'refs/heads/main';
const NO_SUCH_REF = '0'.repeat(40);
/** A loose ref as git reads one: the hash, then the end of the file, white space or a null byte. */
const HOLDS = /^([0-9a-fA-F]{40})(?:$|[\0 \t\n\v\f\r])/;
const PACKED = /^([0-9a-fA-F]{40}) (.*)$/;
const REF_CAP = 16 * 1024 * 1024;

export const NOT_ON_MAIN = 'the checkout is not on main; go back with git checkout main';

/** One git command of the repository, its output trimmed. */
export type RunGit = (args: string[], input?: string) => string;

/** What has moved so far, noted as soon as it has, so that a refusal later on can tell it. */
export type Moves = {
  told: string[];
  /** There was no main, and a second name became it. */
  mainMade: boolean;
  /** A name at the head has moved. It got no stray branch, since main is to stand there. */
  headMoved: boolean;
};

type Second = {
  ref: string;
  /** As it is told: without `refs/heads/`, or in full when the folder is spelled otherwise. */
  name: string;
  /** Null when git reads no hash there: a symbolic ref, junk, a link that leads to neither. */
  commit: string | null;
};
/** What lies at a loose name: where it leads, if it is a link, and the bytes git reads. */
type Content = { link: string | null; bytes: Buffer };
type Loose = Second & Content;

/** Whether anything has that name, a link that leads nowhere as well. */
export const exists = (path: string | Buffer): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
};

/** A link where a folder has to be, `folder` by the name it is told with: somebody may be at work in the project. */
export class LinkInTheWay extends Error {
  readonly folder: string;
  constructor(folder: string, why: string) {
    super(`${folder} ${why}`);
    this.folder = folder;
  }
}

/**
 * Makes one folder for what is moved, or takes the one that is there, but never a link: what is moved would land behind
 * it. Asked again right before each thing goes in, since somebody may have changed it. `told` is its name in the refusal.
 */
export function ownFolder(path: string | Buffer, told: string): void {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    const st = lstatSync(path);
    if (st.isSymbolicLink()) throw new LinkInTheWay(told, 'is not a folder of its own');
    if (!st.isDirectory()) throw new Error(`${told} is not a folder of its own`);
  }
}

/** Writes a file so that no reader sees it half done: a random dot name made with O_EXCL (never through a link), then a rename. */
export function writeBeside(dir: string, name: string, text: string): void {
  const tmp = join(dir, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, text, { flag: 'wx', mode: 0o644 });
    renameSync(tmp, join(dir, name));
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to remove
    }
    throw e;
  }
}

/**
 * Writes one of git's own files as git does: `<file>.lock` is made, which only one process can, the text goes into it,
 * and it is renamed onto the file. `next` gives the text and is asked under the lock, so no git changes the file between
 * what it reads and the rename; null leaves the file as it is.
 */
function writeLocked(gitDir: string, file: string, next: () => string | null): void {
  const path = join(gitDir, file);
  const lock = `${path}.lock`;
  try {
    writeFileSync(lock, '', { flag: 'wx', mode: 0o644 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    throw new Error(`.git/${file}.lock is there: another git is at work, or one was cut short; when none runs, remove it and run restore again`);
  }
  let renamed = false;
  try {
    const text = next();
    if (text === null) return;
    writeFileSync(lock, text, 'latin1');
    renameSync(lock, path);
    renamed = true;
  } finally {
    // Once renamed, a lock of that name is another git's.
    if (!renamed) unlinkSync(lock);
  }
}

type Drop = (ref: string, commit: string) => boolean;

/** packed-refs without the lines `drop` picks (and their peeled lines); the removed lines, or null when none. */
function cutPacked(text: string, drop: Drop): { kept: string; removed: string } | null {
  const kept: string[] = [];
  const removed: string[] = [];
  let dropping = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('^')) {
      (dropping ? removed : kept).push(line);
      continue;
    }
    dropping = line.length > 41 && line[40] === ' ' && drop(line.slice(41), line.slice(0, 40).toLowerCase());
    (dropping ? removed : kept).push(line);
  }
  return removed.length === 0 ? null : { kept: kept.join('\n'), removed: removed.join('\n') + '\n' };
}

/** The text of packed-refs, one character for each byte: a ref's name may be in any encoding, and has to stay as it is. */
const packedText = (gitDir: string): string => (exists(join(gitDir, 'packed-refs')) ? readFileSync(join(gitDir, 'packed-refs'), 'latin1') : '');

/** Cuts the lines `drop` picks out of packed-refs, under git's lock. `keep` gets them, as latin1, before they are gone. */
export function cutPackedRefs(gitDir: string, drop: Drop, keep: (removed: string) => void): void {
  // Nothing to cut: then a lock that was left behind is not in the way.
  if (cutPacked(packedText(gitDir), drop) === null) return;
  writeLocked(gitDir, 'packed-refs', () => {
    const cut = cutPacked(packedText(gitDir), drop);
    if (cut === null) return null;
    keep(cut.removed);
    return cut.kept;
  });
}

const utcDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10).replaceAll('-', '');

/**
 * The stray branch for `commit`. One that is there at that very commit counts as made, but not one that only follows
 * another branch, as a symbolic ref or as a link to its file: it would move with that branch and hold nothing.
 */
export function keepStray(git: RunGit, gitDir: string, commit: string, time: number): { stray: string; made: boolean } {
  const stray = `stray/${utcDate(time)}-${commit.slice(0, 7)}`;
  const ref = `refs/heads/${stray}`;
  if (git(['for-each-ref', '--format=%(refname)', 'refs/heads/stray']).split('\n').includes('refs/heads/stray')) {
    throw new Error('the branch stray is in the way; rename it with git branch -m stray stray-old and run restore again');
  }
  const there = git(['for-each-ref', '--format=%(objectname) %(refname) %(symref)', ref]);
  const file = join(gitDir, ref);
  // git lists no symbolic ref that leads nowhere, but its file is there.
  const loose = exists(file);
  if (there !== '' || loose) {
    // git shows a link as a branch like any other.
    const plain = there.endsWith(` ${ref}`) && !(loose && lstatSync(file).isSymbolicLink());
    if (plain && there === `${commit} ${ref}`) return { stray, made: false };
    // git may list a branch below that name instead, as in a folder. There may be no folder, only a line in packed-refs;
    // and where there is one, moving it by hand would leave the branch's log behind, which is in git's way.
    const listed = there.split(' ')[1]?.slice('refs/heads/'.length) ?? stray;
    const step = plain || listed !== stray ? `git branch -m ${listed} ${listed.replace(stray, `${stray}-old`)}` : `mv -n .git/${ref} .git/${ref}-old`;
    throw new Error(`${stray} already exists; give it another name, for example ${step}, and run restore again`);
  }
  git(['update-ref', '--no-deref', ref, commit, NO_SUCH_REF]);
  return { stray, made: true };
}

/**
 * For a refusal: when a name at the head has moved and main does not stand there, the head could be on no branch, so it
 * gets a stray branch now. Returns what is to be told about it.
 */
export function keepHead(git: RunGit, gitDir: string, head: string, time: number, moves: Moves): string {
  if (!moves.headMoved) return '';
  try {
    if (git(['for-each-ref', '--format=%(objectname)', MAIN]) === head) return '';
    return `; the head is kept on ${keepStray(git, gitDir, head, time).stray}`;
  } catch (e) {
    return `; the head may be on no branch, keep it with git branch kept-head ${head} (${(e as Error).message})`;
  }
}

/**
 * A folder spelled otherwise is refused: git then lists main itself under that spelling, and the file in it is main's
 * own, not a branch to move aside.
 */
function spelledAsGitDoes(parent: string, name: string, told: string): void {
  const listed = readdirSync(parent);
  if (listed.includes(name)) return;
  const other = listed.find((n) => n.toLowerCase() === name);
  if (other !== undefined) throw new Error(`the folder ${told}/${name} is spelled ${other}; put it right with mv ${told}/${other} ${told}/${name}`);
}

/**
 * What lies at `path`, a loose name of the folder `heads` or one just moved out of it: a link is followed from `heads`,
 * as git followed it. Nothing is waited for, and what is no file has no bytes.
 */
function contentOf(path: string, heads: string): Content {
  const link = lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null;
  const file = link === null ? path : isAbsolute(link) ? link : `${heads}/${link}`;
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (e) {
    // A link that leads nowhere: git finds nothing there either.
    if (link !== null && ['ENOENT', 'ENOTDIR', 'ELOOP'].includes((e as NodeJS.ErrnoException).code ?? '')) return { link, bytes: Buffer.alloc(0) };
    throw e;
  }
  try {
    const st = fstatSync(fd);
    if (st.isDirectory()) throw new Error('it is a folder');
    if (st.size > REF_CAP) throw new Error('it is too big');
    return { link, bytes: st.isFile() ? readFileSync(fd) : Buffer.alloc(0) };
  } finally {
    closeSync(fd);
  }
}

const sameContent = (a: Content, b: Content): boolean => a.link === b.link && a.bytes.equals(b.bytes);

/** Whether git looks for branches in there, which it does through a link as well. */
function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** A name that is moved by hand while HEAD stands on it: then HEAD has to come back to main as well. */
const headToo = (ref: string, at: string | null): string => (at === ref && ref !== MAIN ? `, then git symbolic-ref HEAD ${MAIN}` : '');

/**
 * The hash a file begins with, as git would read a ref from it, or null. A link is followed, as git follows it; only the
 * start is read, only of a real file at the end, and nothing is waited for.
 */
function startsWith(path: string): string | null {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      if (!fstatSync(fd).isFile()) return null;
      const start = Buffer.alloc(41);
      const n = readSync(fd, start, 0, start.length, 0);
      return HOLDS.exec(start.toString('latin1', 0, n))?.[1]!.toLowerCase() ?? null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/**
 * The step that keeps the commit such a file names, before the file leaves the .git folder. Nothing when git has no such
 * commit, or a branch of the name for it stands there already. A name that is taken otherwise is passed over.
 */
function keepFirst(git: RunGit, path: string): string {
  const hash = startsWith(path);
  const commit = hash === null ? null : asked(git, ['rev-parse', '--verify', '--quiet', `${hash}^{commit}`]);
  if (commit === null) return '';
  for (let n = 1; ; n += 1) {
    const name = `kept-${commit.slice(0, 12)}${n === 1 ? '' : `-${n}`}`;
    const ref = `refs/heads/${name}`;
    // The branch of that name, or those in a folder of that name.
    const there = git(['for-each-ref', '--format=%(objectname) %(refname) %(symref)', ref]);
    // One that only follows another branch would move with it and keep nothing.
    if (there === `${commit} ${ref}`) return '';
    if (there === '') return `keep its commit with git branch ${name} ${commit}, then `;
  }
}

function looseSecond(git: RunGit, heads: string, name: string): Loose {
  const ref = `refs/heads/${name}`;
  let content: Content;
  try {
    content = contentOf(join(heads, name), heads);
  } catch (e) {
    // chmod helps only where reading was refused.
    const refused = ['EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '');
    const step = refused ? `make it readable with chmod u+r .git/${ref}` : `${keepFirst(git, join(heads, name))}move .git/${ref} out of the .git folder`;
    throw new Error(`${ref} cannot be read (${(e as Error).message}); ${step}, and run restore again`);
  }
  return { ref, name, commit: HOLDS.exec(content.bytes.toString('latin1'))?.[1]!.toLowerCase() ?? null, ...content };
}

/**
 * The branch HEAD names, or null when it is detached. The file is read: git follows the name further, and through a
 * second name that is symbolic or junk it answers with another branch, or not at all.
 */
export function headBranch(gitDir: string): string | null {
  return /^ref: (\S+)\n$/.exec(readPlain(join(gitDir, 'HEAD'), REF_CAP).toString('utf8'))?.[1] ?? null;
}

/**
 * Refuses while a linked worktree stands on a second name, whether or not there is such a branch: a disk that ignores
 * case finds main's own file under any spelling. The worktree's next commit would move main, or make the name again.
 */
function noWorktreeOnSecond(gitDir: string): void {
  const all = join(gitDir, 'worktrees');
  for (const n of exists(all) ? readdirSync(all) : []) {
    const dir = join(all, n);
    let at: string | null;
    try {
      at = headBranch(dir);
    } catch {
      // No plain file HEAD there.
      continue;
    }
    if (at === null || !isSecond(at)) continue;
    let where = `.git/worktrees/${n}`;
    let step = 'in it, run for example git checkout -b main-old';
    try {
      const path = /^([\s\S]+)\/\.git\n$/.exec(readPlain(join(dir, 'gitdir'), REF_CAP).toString('utf8'))?.[1];
      // git may write it as seen from this folder.
      if (path !== undefined) where = resolve(dir, path);
      // What is staged in a worktree is only in its folder in .git, and prune removes that: so not for one that is away.
      if (path !== undefined && !exists(join(where, '.git'))) {
        step =
          'its folder is not there: if its disk is not mounted, mount it; if it was moved, run git worktree repair and its new path; if it was deleted, run git worktree prune, after git worktree unlock and its path if it is locked';
      }
    } catch {
      // Then its folder in .git is all there is to name.
    }
    throw new Error(`the worktree at ${shown(Buffer.from(where))} stands on ${at}; ${step}, and run restore again`);
  }
}

/** What git answers, or null when it says no. When it ends without a status (stopped, or never run) it has said nothing. */
function asked(git: RunGit, args: string[]): string | null {
  try {
    return git(args);
  } catch (e) {
    if (typeof (e as { status?: unknown }).status !== 'number') throw e;
    return null;
  }
}

/** Every hash must be a whole commit of this repository: a stray branch can hold nothing else. */
function onlyCommits(git: RunGit, loose: Loose[], packed: Second[], at: string | null): void {
  for (const s of [...loose, ...packed]) {
    // Asked for as a commit, the object is read and held against its hash; a tag answers with the commit it is on.
    const found = s.commit === null ? null : asked(git, ['rev-parse', '--verify', '--quiet', `${s.commit}^{commit}`]);
    if (found === s.commit) continue;
    const step = 'bytes' in s ? `move it aside with mv .git/${s.ref} .git/moved-${s.name}` : 'take its line out of .git/packed-refs';
    const why = found === null ? 'which is no commit in this repository, so there is nothing to keep; ' : `a tag on the commit ${found}; keep that with git branch kept-main ${found}, then `;
    throw new Error(`${s.ref} names ${s.commit}, ${why}${step}${headToo(s.ref, at)}`);
  }
}

/** Whether there is a file at `path` other than `file`: on a disk that ignores case, `Main` is found as `main` as well. */
const anotherAt = (path: string, file: string): boolean => exists(path) && lstatSync(path).ino !== lstatSync(file).ino;

/** Puts a name back where it was; false when something else has come there, or when it cannot be done. */
function putBack(now: string, was: string): boolean {
  try {
    if (anotherAt(was, now)) return false;
    renameSync(now, was);
    return true;
  } catch {
    return false;
  }
}

const changed = (ref: string, where = ''): Error => new Error(`${ref} changed while restore ran; ${where}run it again`);

/**
 * Finds the second names of main, keeps each commit that is not the head on a stray branch, sets a HEAD that stands on
 * one of them back to main, and moves them aside; without any main, one of them becomes it.
 */
export function moveSecondNames(o: { repo: string; git: RunGit; head: string; time: number; moves: Moves }): void {
  const { git, head, time, moves } = o;
  const gitDir = join(o.repo, '.git');
  spelledAsGitDoes(gitDir, 'refs', '.git');
  spelledAsGitDoes(join(gitDir, 'refs'), 'heads', '.git/refs');

  // git keeps no folder refs/heads when every branch is packed.
  const heads = join(gitDir, 'refs', 'heads');
  const files = exists(heads) ? readdirSync(heads) : [];
  const packedRefs = packedText(gitDir)
    .split('\n')
    .flatMap((l) => {
      const m = PACKED.exec(l);
      return m === null ? [] : [{ commit: m[1]!.toLowerCase(), ref: m[2]! }];
    });
  const looseFiles = files.filter((n) => isSecond(`refs/heads/${n}`));
  const packed: Second[] = packedRefs.filter((r) => isSecond(r.ref)).map((r) => ({ ...r, name: r.ref.startsWith('refs/heads/') ? r.ref.slice('refs/heads/'.length) : r.ref }));
  if (looseFiles.length === 0 && packed.length === 0) {
    noWorktreeOnSecond(gitDir);
    return;
  }

  // A move under a link would act on its target.
  if (exists(heads) && lstatSync(heads).isSymbolicLink()) throw new Error('.git/refs/heads is a link; put the folder it leads to in its place, and run restore again');
  const at = headBranch(gitDir);
  for (const n of [...looseFiles, ...files.filter((f) => f === 'main')]) {
    if (!isFolder(join(heads, n))) continue;
    throw new Error(`refs/heads/${n} is a folder; rename it, for example mv -n .git/refs/heads/${n} .git/refs/heads/moved-main, and the branches in it keep their commits${headToo(`refs/heads/${n}`, at)}`);
  }
  const loose = looseFiles.map((n) => looseSecond(git, heads, n));
  onlyCommits(git, loose, packed, at);
  if (at !== MAIN && ![...loose, ...packed].some((s) => s.ref === at)) throw new Error(NOT_ON_MAIN);
  noWorktreeOnSecond(gitDir);

  // Without any main, one of the names becomes it; which one does not matter, since each commit has its stray branch.
  const hasMain = files.includes('main') || packedRefs.some((r) => r.ref === MAIN);
  const becomes = hasMain ? undefined : loose.find((s) => s.commit !== null);
  const fromPacked = hasMain || becomes !== undefined ? undefined : packed[0];

  const strays = new Map<Second, string>();
  for (const s of [...loose, ...packed]) if (s.commit !== null && s.commit !== head) strays.set(s, keepStray(git, gitDir, s.commit, time).stray);
  const note = (s: Second, what: string): void => {
    const stray = strays.get(s);
    const line = `the branch ${s.name} ${what}${stray === undefined ? '' : `, its commit is on ${stray}`}`;
    if (!moves.told.includes(line)) moves.told.push(line);
    if (s.commit === head) moves.headMoved = true;
  };

  const aside = join(gitDir, `guard-restored-${time}`);
  const place = (): void => ownFolder(aside, `.git/guard-restored-${time}`);
  place();

  // HEAD before the move, so that a run cut short is one a second run can finish.
  if (at !== MAIN) {
    git(['symbolic-ref', 'HEAD', MAIN]);
    moves.told.push('HEAD was set back to main');
  }

  /** Renames a name, then looks at it again where it lies: only what was read before, and so was kept, may go. */
  const move = (s: Loose, to: string, expected: Content): void => {
    const from = join(heads, s.name);
    if (s === becomes && anotherAt(to, from)) throw changed(MAIN);
    renameSync(from, to);
    let same = false;
    try {
      same = sameContent(contentOf(to, heads), expected);
    } catch {
      // It is something else by now.
    }
    if (!same && putBack(to, from)) throw changed(s.ref);
    if (s === becomes) moves.mainMade = true;
    if (!same) throw changed(s.ref, `what stood there last is now .git/${relative(gitDir, to)}; `);
    note(s, s === becomes ? 'was renamed to main' : 'was moved aside');
  };

  // Loose names go first: with a file `Main` there, git would write main into it.
  for (const s of loose) {
    const kept = join(aside, `second-${s.name}`);
    place();
    if (s !== becomes) {
      move(s, kept, s);
      continue;
    }
    if (s.link === null) writeFileSync(kept, s.bytes, { flag: 'wx', mode: 0o600 });
    else symlinkSync(s.link, kept);
    // Written as git writes it while it still has its own name, then renamed once: at no moment is there a main that a
    // second run could not go on from.
    const asGit = `${s.commit}\n`;
    writeLocked(gitDir, s.ref, () => {
      if (!sameContent(contentOf(join(heads, s.name), heads), s)) throw changed(s.ref);
      return asGit;
    });
    move(s, join(heads, 'main'), { link: null, bytes: Buffer.from(asGit) });
  }
  if (packed.length > 0) {
    // main is made before its line under another spelling is cut.
    if (fromPacked !== undefined) {
      git(['update-ref', '--no-deref', MAIN, fromPacked.commit!, NO_SUCH_REF]);
      moves.mainMade = true;
      moves.told.push(`main was made at the commit of the branch ${fromPacked.name}`);
    }
    // Only a line that was read before, and so was kept, may go.
    const read = new Set(packed.map((s) => `${s.commit} ${s.ref}`));
    const drop = (ref: string, commit: string): boolean => {
      if (isSecond(ref) && !read.has(`${commit} ${ref}`)) throw changed(ref);
      return isSecond(ref);
    };
    cutPackedRefs(gitDir, drop, (removed) => {
      place();
      writeFileSync(join(aside, 'packed-refs-second'), removed, { flag: 'wx', mode: 0o600, encoding: 'latin1' });
    });
    for (const s of packed) note(s, 'was moved aside');
  }
  if (!hasMain && !moves.mainMade) throw new Error(`${MAIN} is not a commit: there is none; make it with git update-ref --no-deref ${MAIN} ${head}, and run restore again`);
}

/** Whether every file of the checkout is as the index has it. */
export function filesAsIndex(git: RunGit): boolean {
  // Its exit code says nothing here: it is for the index's notes on the files, which diff-files reads.
  asked(git, ['update-index', '-q', '--refresh']);
  return asked(git, ['diff-files', '--quiet']) !== null;
}

/**
 * A commit that the index and the files both stand at: the head, or that of any branch. A checkout there holds nothing
 * that would be lost, so it can be moved from. This is how a run that was cut short, or refused for a changed file, is
 * finished by the next one, when the second name it moved is gone.
 */
export function cleanAt(git: RunGit, head: string): string | undefined {
  if (!filesAsIndex(git)) return undefined;
  const held = git(['for-each-ref', '--format=%(objectname)', 'refs/heads/']).split('\n').filter((c) => c !== '');
  return [...new Set([head, ...held])].find((c) => asked(git, ['diff-index', '--quiet', '--cached', c]) !== null);
}
