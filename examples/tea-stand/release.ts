import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';

// Core is plain JavaScript: loaded by a computed specifier, typed here, so tsc does not follow it.
const { treeEntries, hashEntries } = (await import(
  new URL('../../core/scripts/lib/version.mjs', import.meta.url).href
)) as {
  treeEntries: (repo: string, rev: string, opts: { scope: boolean }) => { commit: string | null; problems: unknown[]; entries: unknown };
  hashEntries: (entries: unknown) => { hash: string | null };
};
const { readChangelog } = (await import(new URL('../../core/scripts/lib/changelog.mjs', import.meta.url).href)) as {
  readChangelog: (
    text: string,
    opts: { approval: boolean },
  ) => { value: Map<string, { hash: string; approved: string | null }> | null };
};

export type Release =
  | { kind: 'released'; commit: string; hash: string }
  | { kind: 'stand-in'; commit: string; hash: string; why: string; approved: boolean }
  | { kind: 'none'; problem: string };

const makeGit = (home: string) => (repo: string, args: string[]): string | null => {
  const r = spawnSync('/usr/bin/git', ['-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    env: {
      PATH: `/usr/bin:/bin:${dirname(process.execPath)}`,
      HOME: home,
      TMPDIR: tmpdir(),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Sam',
      GIT_COMMITTER_NAME: 'Sam',
      GIT_AUTHOR_EMAIL: '',
      GIT_COMMITTER_EMAIL: '',
    },
  });
  return r.status === 0 ? r.stdout : null;
};

// The scoped hash (core/ and VERSION) of a commit, or null when it cannot be taken.
function coreHash(repo: string, rev: string): string | null {
  const t = treeEntries(repo, rev, { scope: true });
  if (t.commit === null || t.problems.length > 0) return null;
  return hashEntries(t.entries).hash;
}

// The trunk: refs/heads/main, else refs/remotes/origin/main (a branch clone or a detached checkout), else null.
// Asked for by exactly that name: rev-parse would also take a tag such as refs/tags/refs/heads/main.
export function findTrunk(repo: string, home?: string): string | null {
  const git = makeGit(home ?? process.env.HOME ?? '/nonexistent');
  for (const ref of ['refs/heads/main', 'refs/remotes/origin/main']) {
    if (git(repo, ['show-ref', '--verify', '--quiet', ref]) !== null) return ref;
  }
  return null;
}

// The one sentence for a repository that has neither trunk, with the remedy.
export const noTrunkSentence = (repo: string): string =>
  `neither main nor origin/main is in ${repo}; fetch it first: git fetch origin main:refs/remotes/origin/main`;

// `home` is the caller's own throwaway home for the git commands; without it, the process's HOME.
export function findRelease(repo: string, version: string, home?: string): Release {
  const git = makeGit(home ?? process.env.HOME ?? '/nonexistent');
  const trunk = findTrunk(repo, home);
  if (trunk === null) return { kind: 'none', problem: noTrunkSentence(repo) };
  const on = trunk === 'refs/heads/main' ? 'main' : 'origin/main';
  const noEntry: Release = { kind: 'none', problem: `no change log entry for ${version} on ${on}` };
  const text = git(repo, ['show', `${trunk}:CHANGELOG.md`]);
  if (text === null) return noEntry;
  const log = readChangelog(text, { approval: false });
  const entry = log.value?.get(version);
  if (!entry) return noEntry;
  const hash: string = entry.hash;

  // Fast path: the commits that wrote the hash into the change log, newest first, each then its first parent.
  const wrote = (git(repo, ['log', '--format=%H', `-S${hash}`, trunk, '--', 'CHANGELOG.md']) ?? '')
    .split('\n')
    .filter(Boolean);
  let commit: string | undefined;
  for (const w of wrote) {
    const parent = git(repo, ['rev-parse', '--verify', '--quiet', `${w}^1`])?.trim();
    commit = [w, parent].find((c) => c && coreHash(repo, c) === hash);
    if (commit !== undefined) break;
  }
  if (commit === undefined) {
    const listing = git(repo, ['rev-list', trunk, '--', 'core', 'VERSION']) ?? '';
    commit = listing.split('\n').filter(Boolean).find((c) => coreHash(repo, c) === hash);
  }
  if (commit === undefined) {
    return {
      kind: 'none',
      problem: `no release has been tagged yet: no commit on ${on} holds the core of ${version} (${hash}); in a shallow clone, run git fetch --unshallow`,
    };
  }

  const tagged = git(repo, ['rev-parse', '--verify', '--quiet', `refs/tags/v${version}^{commit}`])?.trim();
  const approved = entry.approved !== null;
  if (!tagged) return { kind: 'stand-in', commit, hash, why: `no tag v${version}`, approved };
  if (coreHash(repo, tagged) !== hash) {
    return { kind: 'stand-in', commit, hash, why: `the tag v${version} does not hold the change log's core`, approved };
  }
  if (!approved) {
    return { kind: 'stand-in', commit, hash, why: `the ${version} entry has no Approved line`, approved };
  }
  return { kind: 'released', commit: tagged, hash };
}
