// The one rule for the commit of main, and of any branch the core names. `refs/heads/main` alone is no safe
// name: git resolves it to a tag of that whole name when the branch is gone, and on a disk that ignores case
// to a second branch `Main` beside a packed main. So git first lists the ref, which must come back as one
// whole line (a commit, this exact name, no symbolic target), then looks the exact name up, which must give
// the same commit.
// mac/main-commit.ts holds the same two calls for main; mac/main-ref-same.test.ts holds them equal.
import fs from 'node:fs';

export const NOT_ONE_MAIN = 'main is not one plain branch: another branch or tag has its name, or it points elsewhere';
export const NO_MAIN = 'there is no branch main';

/** A branch the core names that is there and is not one plain branch: the message says what stands there. */
export class NotPlain extends Error {}

/**
 * @param {(args: string[]) => string} run
 * @param {string} ref
 */
const listRef = (run, ref) => run(['for-each-ref', '--ignore-case', '--format=%(objectname) %(objecttype) %(refname) %(symref)', ref]);

/**
 * Whether the exact name looks up to this commit.
 * @param {(args: string[]) => string} run
 * @param {string} ref
 * @param {string} commit
 */
function looksUp(run, ref, commit) {
  try {
    return run(['show-ref', '--verify', ref]) === `${commit} ${ref}\n`;
  } catch {
    return false;
  }
}

/**
 * The commit of main, or null when there is no main. `run` runs one git command in the repository, gives its
 * output, and throws when the command fails; a listing that fails is thrown on, since it says nothing of main.
 * @param {(args: string[]) => string} run
 * @returns {string | null}
 */
export function commitOfMain(run) {
  const listed = listRef(run, 'refs/heads/main');
  if (listed === '') return null;
  const found = /^([0-9a-f]{40}|[0-9a-f]{64}) commit refs\/heads\/main \n$/.exec(listed);
  if (found === null || !looksUp(run, 'refs/heads/main', found[1])) throw new Error(NOT_ONE_MAIN);
  return found[1];
}

/**
 * The same, for a reader that cannot go on without a main.
 * @param {(args: string[]) => string} run
 * @returns {string}
 */
export function mainOf(run) {
  const commit = commitOfMain(run);
  if (commit === null) throw new Error(NO_MAIN);
  return commit;
}

/**
 * A ref file, broken or not, that git may leave out of its listing without a word. The path is put together
 * here: git's --git-path fails where a part of it is a file, as refs/heads is with reftable, and follows a
 * link, which is the older form of a symbolic ref.
 * @param {(args: string[]) => string} run
 * @param {string} ref
 */
function refFileThere(run, ref) {
  const common = run(['rev-parse', '--path-format=absolute', '--git-common-dir']).replace(/\n$/, '');
  try {
    return !fs.lstatSync(`${common}/${ref}`).isDirectory();
  } catch (e) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (e);
    return code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'ENAMETOOLONG';
  }
}

/**
 * The commit of one branch by its short name (`piece/x`), or null when nothing stands there. Anything
 * else that stands there is thrown as NotPlain; `run` is as for commitOfMain.
 * @param {(args: string[]) => string} run
 * @param {string} branch
 * @returns {string | null}
 */
export function commitOfBranch(run, branch) {
  // no branch can have such a name, and git would list by it as a pattern
  if (/[*?[\\]|\/$|\/[./]/.test(branch)) return null;
  const ref = `refs/heads/${branch}`;
  const below = `${ref}/`.toLowerCase();
  const lines = listRef(run, ref)
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [id, type, name, target] = line.split(' ');
      return { id, type, name, target };
    })
    // a branch below the name is nothing: git cannot hold both
    .filter((l) => !l.name.toLowerCase().startsWith(below));
  if (lines.length === 0) {
    if (refFileThere(run, ref)) throw new NotPlain(`${branch} cannot be read`);
    return null;
  }
  const symbolic = lines.find((l) => l.name === ref && l.target !== '');
  if (symbolic !== undefined) throw new NotPlain(`${branch} only points at ${symbolic.target}`);
  const other = lines.find((l) => l.name !== ref);
  if (other !== undefined) throw new NotPlain(`another branch, ${other.name.slice('refs/heads/'.length)}, has the name ${branch} in other letters`);
  const [{ id, type }] = lines;
  if (type !== 'commit') throw new NotPlain(`${branch} is not a commit`);
  if (!looksUp(run, ref, id)) throw new NotPlain(`${branch} cannot be read`);
  return id;
}

/**
 * The line for a branch that is not there; it names a ref that has the branch's whole name, if one does.
 * @param {(args: string[]) => string} run
 * @param {string} branch
 * @returns {string}
 */
export function noBranchLine(run, branch) {
  const named = ['tags', 'heads', 'remotes'].map((d) => `refs/${d}/refs/heads/${branch}`).concat(`refs/refs/heads/${branch}`);
  const there = new Set(run(['for-each-ref', '--format=%(refname)', ...named]).split('\n'));
  const first = named.find((r) => there.has(r));
  return first === undefined ? `no branch ${branch}` : `no branch ${branch}: ${first} is no branch`;
}
