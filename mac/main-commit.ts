// What a project's main is at, and what its display was built from.
import { execFile } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const MAX_DISPLAY_BYTES = 8 * 1024 * 1024;

// The one rule for the commit of main, for the Mac side and the adapters, each through its own git. The guard keeps a
// copy of it (guard/main-commit.ts). The first call lists the ref and must come back as one whole line: 40 hex, a commit, the name
// refs/heads/main, and no symbolic target. Anything else, including a sibling ref or a tag, is refused. The second
// looks the exact name up and must give the same hash, so a state where git's listing and git's lookup disagree (a
// link or a broken case variant beside a packed main) gives nothing.
const LIST_MAIN = ['for-each-ref', '--ignore-case', '--format=%(objectname) %(objecttype) %(refname) %(symref)', 'refs/heads/main'];
const LOOK_UP_MAIN = ['show-ref', '--verify', 'refs/heads/main'];

// The list was not main's one line; `listed` is what git gave, for a caller that says why.
export class NotMain extends Error {
  readonly listed: string;
  constructor(listed: string) {
    super('refs/heads/main is not a commit');
    this.listed = listed;
  }
}

function listedMain(listed: string): string {
  const found = /^([0-9a-f]{40}) commit refs\/heads\/main \n$/.exec(listed);
  if (found === null) throw new NotMain(listed);
  return found[1]!;
}

function sameMain(commit: string, lookedUp: string): string {
  if (lookedUp !== `${commit} refs/heads/main\n`) throw new Error('refs/heads/main lookup disagrees');
  return commit;
}

/** `git` runs one git command in the repository, gives its output, and throws when the command fails. */
export function commitOfMain(git: (args: string[]) => string): string {
  const commit = listedMain(git([...LIST_MAIN]));
  return sameMain(commit, git([...LOOK_UP_MAIN]));
}

// The core knows no adapter, so the flags and the environment below are its own; an adapter's git should use the same.
const GIT_FLAGS = ['--no-replace-objects', '--no-lazy-fetch', '--no-pager', '-c', 'log.showSignature=false', '-c', 'core.fsmonitor=false'];

// The one rule for the folder main is read in: a full path whose .git is a real folder, since a link or a gitfile could
// point git anywhere. Gives that .git, or null.
export function gitFolder(repo: string): string | null {
  if (!isAbsolute(repo)) return null;
  const gitDir = join(resolve(repo), '.git');
  try {
    return lstatSync(gitDir).isDirectory() ? gitDir : null;
  } catch {
    return null;
  }
}

export async function mainCommit(repo: string): Promise<string> {
  try {
    const gitDir = gitFolder(repo);
    if (gitDir === null) throw new Error('no git folder');
    // Nothing is inherited, and GIT_DIR names the repository.
    const env = {
      PATH: '/usr/bin:/bin',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_NO_LAZY_FETCH: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_DIR: gitDir,
    };
    const git = async (args: string[]) => (await run('/usr/bin/git', [...GIT_FLAGS, ...args], { env, encoding: 'utf8', timeout: 10_000 })).stdout;
    const commit = listedMain(await git(LIST_MAIN));
    return sameMain(commit, await git(LOOK_UP_MAIN));
  } catch {
    throw new Error('main cannot be read');
  }
}

export function builtCommit(displayFile: string): string | null {
  let fd: number | undefined;
  try {
    // No link is followed, and a pipe cannot make the open wait.
    fd = openSync(displayFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_DISPLAY_BYTES) return null;
    const commit: unknown = JSON.parse(readFileSync(fd, 'utf8'))?.built?.commit;
    return typeof commit === 'string' && /^[0-9a-f]{7,40}$/.test(commit) ? commit : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
