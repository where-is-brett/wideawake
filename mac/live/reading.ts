// What a copy may not read in the folder it is at work in: all that git does not have on record there, every
// repository inside, and `.git`. The program is handed this as deny rules beside those of the core's settings template.
// How it takes such a rule was found by trying it, and the check of a version tries it again.
import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, realpathSync, type Dirent, type Stats } from 'node:fs';
import { dirname, join } from 'node:path';

/** Git's answers are read up to this size; one that is longer is cut, and then no copy starts. */
export const READ_BYTES = 4 * 1024 * 1024;
/** Git has this long for each answer. */
export const GIT_MS = 5000;
/** All of it together, git's answers and the look at the disk, has this long: the program does nothing else meanwhile. */
export const LOOK_MS = 10_000;
/** The most paths that are refused one by one. */
export const MAX_PATHS = 2000;
/**
 * The most bytes of rules together. Well above this the program's searches find nothing, without saying that anything
 * is wrong.
 */
export const MAX_RULE_BYTES = 100 * 1024;

/** Why the paths cannot be had. The log says these words and no other. */
export type Why = 'git failed' | 'no repository' | 'no work tree' | 'fsmonitor' | 'look too long' | 'answer cut' | 'too many paths' | 'rules too long' | 'lead folder';

export class Unreadable extends Error {
  readonly word: Why;
  constructor(word: Why) {
    super(word);
    this.word = word;
  }
}

const TEMPLATE = (JSON.parse(readFileSync(new URL('../../core/templates/claude/settings-deny.json', import.meta.url), 'utf8')) as { permissions: { deny: string[] } }).permissions.deny;
/** `.git` at any depth: git names none of those that lie in a folder on record. */
const GIT_ANYWHERE = ['Read(//**/.git)', 'Read(//**/.git/**)'];

/** The rule that refuses one path: a whole path, a folder ending in `/`. */
export function ruleFor(path: string): string {
  // These three mean something in a rule unless a backslash is before them; every other sign stands for itself, or for
  // more than itself, which only refuses more. A backslash cannot be held at all: no such path comes here.
  const held = (text: string): string => text.replace(/[[\]*]/g, '\\$&');
  return path.endsWith('/') ? `Read(/${held(path.slice(0, -1))}/**)` : `Read(/${held(path)})`;
}

/** All the rules of a copy, for these paths. */
export function denyRules(refused: readonly string[]): string[] {
  return [...TEMPLATE, ...GIT_ANYWHERE, ...refused.map(ruleFor)];
}

/** What git says of the folder, asked before `until` on the clock of `performance`. `well`: how it ends where all is well. */
function git(folder: string, until: number, args: string[], well: readonly (number | null)[] = [0]): string {
  const run = spawnSync('/usr/bin/git', args, {
    cwd: folder,
    // Nothing of this process's environment: it could name another repository. No lock: the folder is only looked at.
    // No test holds that setting: git takes such a lock only where it writes what it found, which these calls do not.
    // No advice, which it gives where errors go: any word there is taken for a failure.
    env: { PATH: '/usr/bin:/bin', GIT_OPTIONAL_LOCKS: '0', GIT_ADVICE: '0' },
    encoding: 'utf8',
    // Never 0, which would be no limit.
    timeout: Math.max(1, Math.min(GIT_MS, Math.round(until - performance.now()))),
    killSignal: 'SIGKILL',
    maxBuffer: READ_BYTES,
  });
  if ((run.error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS') throw new Unreadable('answer cut');
  if (run.stderr?.includes('not a git repository')) throw new Unreadable('no repository');
  if (run.stderr?.includes('must be run in a work tree')) throw new Unreadable('no work tree');
  // Git also ends well where it could not list a folder, and says so. One that was killed has no status.
  if (!well.includes(run.status) || run.stderr !== '') throw new Unreadable('git failed');
  return run.stdout;
}

const entriesOf = (answer: string): string[] => answer.split('\0').filter((entry) => entry !== '');
/** The name in an entry of the index, which has the six figures of its mode before it. */
const nameOf = (entry: string): string => entry.slice(7);

/** The folders that hold something on record, the one that is looked at among them. */
function foldersOf(entries: readonly string[]): Set<string> {
  const folders = new Set(['.']);
  for (const entry of entries) for (let at = dirname(nameOf(entry)); !folders.has(at); at = dirname(at)) folders.add(at);
  return folders;
}

/** What lies in a folder; nothing where it is gone. Where it cannot be listed, git has said so before. */
function listOf(folder: string): Dirent[] {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

function lookAt(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** The one spelling of the lead's folder in which the program and git both see it. */
function realOf(folder: string): string {
  try {
    return realpathSync.native(folder);
  } catch (error) {
    throw new Unreadable((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'no repository' : 'lead folder');
  }
}

/** The paths in `folder` that a copy may not read, each whole and by the folder's real path, a folder ending in `/`. */
export function refusedPaths(folder: string): string[] {
  const own = realOf(folder);
  if (own.includes('\\')) throw new Unreadable('lead folder');
  const until = performance.now() + LOOK_MS;
  /** Before each look at the disk. One that hangs by itself is not ended by this. */
  const onTime = (): void => {
    if (performance.now() >= until) throw new Unreadable('look too long');
  };
  // First of all: `ls-files` starts the program that this setting names, or git's own that then stays. Nothing but a
  // plain no goes on; the short form without a value means yes. Where it is not set, git ends with 1.
  if (!/^(?:(?:false|no|off|0)\n)?$/i.test(git(own, until, ['config', '--get', 'core.fsmonitor'], [0, 1]))) throw new Unreadable('fsmonitor');
  // A setting can have git work in another folder than the one it is asked in: what it says would be of that one. So its
  // top and the way from there to where it takes itself to be must lead here. That it is inside its work tree is not
  // enough: with the top in other capitals it says so, and names some of the paths from the top.
  const said = (option: string): string => git(own, until, ['rev-parse', option]).replace(/\n$/, '');
  const way = said('--show-prefix');
  if (realOf(join(said('--show-toplevel'), way)) !== own) throw new Unreadable('no work tree');
  // All that is not on record, ignored or not, a folder of nothing but such as one entry.
  const names = entriesOf(git(own, until, ['ls-files', '--others', '--directory', '-z']));
  // All that is, each side of a merge by itself. Without the ids that `--stage` gives, which make the answer of a large
  // repository too long.
  const onRecord = entriesOf(git(own, until, ['ls-files', '-z', '--format=%(objectmode) %(path)']));
  // Below the top: the folder itself is not on record, or something else is by its name; git does not say the second.
  if (way !== '' && onRecord.length === 0) throw new Unreadable('lead folder');
  // Git names nothing that stands where something of another kind is on record: each entry is looked at on the disk.
  // Its `--killed` names some of it, and nothing in the middle of a merge.
  for (const entry of onRecord) {
    onTime();
    const name = nameOf(entry);
    // A repository inside, by the mode of its kind. `./` is the lead's folder where it is one that has lost its `.git`.
    if (entry.startsWith('160000 ')) names.push(name === './' ? name : `${name}/`);
    else {
      const there = lookAt(join(own, name));
      if (there?.isDirectory()) names.push(`${name}/`);
      // What a file holds that stands where a link was, was never on record.
      else if (entry.startsWith('120000 ') && there?.isFile()) names.push(name);
    }
  }
  // Nor does it name what is no file, folder or link. The program reads a pipe, and there are programs that hand out
  // secrets by one. A folder that is not on record is refused whole.
  for (const folder of foldersOf(onRecord)) {
    onTime();
    for (const one of listOf(join(own, folder))) if (!one.isFile() && !one.isDirectory() && !one.isSymbolicLink()) names.push(join(folder, one.name));
  }
  const store = lookAt(join(own, '.git'));
  if (store !== null) names.push(store.isDirectory() ? '.git/' : '.git');

  const paths = new Set<string>();
  for (const name of names) {
    onTime();
    if (name === './') throw new Unreadable('lead folder');
    const parts = name.split('/');
    const unheld = parts.findIndex((part) => part.includes('\\'));
    // No rule can hold the name: the folder above it is refused.
    if (unheld === 0) throw new Unreadable('lead folder');
    if (unheld > 0) paths.add(join(own, ...parts.slice(0, unheld), '/'));
    // A link gets no rule: one would refuse what it leads to, on record or not. The program judges a link by where it
    // leads.
    else if (name.endsWith('/') || !lookAt(join(own, name))?.isSymbolicLink()) paths.add(join(own, name));
  }

  const refused = [...paths];
  if (refused.length > MAX_PATHS) throw new Unreadable('too many paths');
  if (Buffer.byteLength(denyRules(refused).join('')) > MAX_RULE_BYTES) throw new Unreadable('rules too long');
  return refused;
}
