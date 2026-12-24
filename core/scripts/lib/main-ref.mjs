// The one rule for the commit of main. `refs/heads/main` alone is no safe name: git resolves it to a tag of
// that whole name when the branch is gone, and on a disk that ignores case to a second branch `Main` beside
// a packed main. So git first lists the ref, which must come back as one whole line (a commit, this exact
// name, no symbolic target), then looks the exact name up, which must give the same commit.
// mac/main-commit.ts holds the same two calls; mac/main-ref-same.test.ts holds them equal.
export const NOT_ONE_MAIN = 'main is not one plain branch: another branch or tag has its name, or it points elsewhere';
export const NO_MAIN = 'there is no branch main';

const LIST_MAIN = ['for-each-ref', '--ignore-case', '--format=%(objectname) %(objecttype) %(refname) %(symref)', 'refs/heads/main'];
const LOOK_UP_MAIN = ['show-ref', '--verify', 'refs/heads/main'];

/**
 * The commit of main, or null when there is no main. `run` runs one git command in the repository, gives its
 * output, and throws when the command fails; a listing that fails is thrown on, since it says nothing of main.
 * @param {(args: string[]) => string} run
 * @returns {string | null}
 */
export function commitOfMain(run) {
  const listed = run([...LIST_MAIN]);
  if (listed === '') return null;
  const found = /^([0-9a-f]{40}|[0-9a-f]{64}) commit refs\/heads\/main \n$/.exec(listed);
  if (found === null) throw new Error(NOT_ONE_MAIN);
  let looked;
  try {
    looked = run([...LOOK_UP_MAIN]);
  } catch {
    throw new Error(NOT_ONE_MAIN);
  }
  if (looked !== `${found[1]} refs/heads/main\n`) throw new Error(NOT_ONE_MAIN);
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
