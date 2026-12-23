// The one rule for the commit of main, repeated from mac/main-commit.ts letter for letter, because the guard is
// installed on its own and imports nothing from outside its folder. main-commit.test.ts holds the two equal.
// A name like refs/heads/main is not enough for git's own lookup: once main is gone, a tag of that name answers, and on
// a disk that ignores case a branch Main answers for a packed main.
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
