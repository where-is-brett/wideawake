import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findRelease, findTrunk } from './release.ts';
import { DEV_TOOLS } from '../../core/scripts/test/dev-tools.mjs';

// Core is plain JavaScript: loaded by a computed specifier, typed here, so tsc does not follow it.
const { treeEntries, hashEntries } = (await import(
  new URL('../../core/scripts/lib/version.mjs', import.meta.url).href
)) as {
  treeEntries: (repo: string, rev: string, opts: { scope: boolean }) => { entries: unknown };
  hashEntries: (entries: unknown) => { hash: string | null };
};

// The rows build small git repositories, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const VERSION = '0.1.0';

let scratch = '';
let home = '';
let counter = 0;

const env = () => ({
  PATH: `/usr/bin:/bin:${dirname(process.execPath)}`,
  HOME: home,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Sam',
  GIT_COMMITTER_NAME: 'Sam',
  GIT_AUTHOR_EMAIL: '',
  GIT_COMMITTER_EMAIL: '',
  ...DEV_TOOLS,
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('/usr/bin/git', args, { cwd, env: env(), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

type Entry = 'approved' | 'unapproved' | 'none' | 'other-hash';

interface Made {
  repo: string;
  commits: string[];
  hash: string;
}

const OTHER_HASH = 'sha256:' + 'ab'.repeat(32);

function changelog(entry: Entry, hash: string): string {
  if (entry === 'none') return '# Change log\n\n## 0.0.1 (2026-01-01)\nHash: sha256:' + 'cd'.repeat(32) + '\n';
  const h = entry === 'other-hash' ? OTHER_HASH : hash;
  const approved = entry === 'unapproved' ? '' : 'Approved: x\n';
  return `# Change log\n\n## ${VERSION} (2026-01-01)\nHash: ${h}\n${approved}`;
}

// Three commits, core/a.mjs holding '1', '2', '3'; the change log's hash is commit 2's core.
function makeRepo(entry: Entry): Made {
  const repo = join(scratch, `repo-${++counter}`);
  mkdirSync(join(repo, 'core'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  const commits: string[] = [];
  const commit = (n: string, log: string) => {
    writeFileSync(join(repo, 'core', 'a.mjs'), `export const n = '${n}';\n`);
    writeFileSync(join(repo, 'VERSION'), `${VERSION}\n`);
    writeFileSync(join(repo, 'CHANGELOG.md'), log);
    git(repo, 'add', 'core/a.mjs', 'VERSION', 'CHANGELOG.md');
    git(repo, 'commit', '-q', '-m', `core ${n}`);
    commits.push(git(repo, 'rev-parse', 'HEAD'));
  };
  commit('1', 'placeholder\n');
  commit('2', 'placeholder\n');
  const t = treeEntries(repo, commits[1], { scope: true });
  const h = hashEntries(t.entries);
  const hash = h.hash as string;
  commit('3', changelog(entry, hash));
  return { repo, commits, hash };
}

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'release-test-'));
  home = join(scratch, 'home');
  mkdirSync(home);
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const NONE_LINE = (hash: string) =>
  `no release has been tagged yet: no commit on main holds the core of ${VERSION} (${hash}); in a shallow clone, run git fetch --unshallow`;

test('no tag: a stand-in at the newest commit holding the change log core', () => {
  const m = makeRepo('unapproved');
  const r = findRelease(m.repo, VERSION);
  expect(r).toMatchObject({ kind: 'stand-in', commit: m.commits[1], hash: m.hash, why: 'no tag v0.1.0', approved: false });
});

test('no tag, and the entry already approved: still a stand-in, for the missing tag', () => {
  const m = makeRepo('approved');
  const r = findRelease(m.repo, VERSION);
  expect(r).toMatchObject({ kind: 'stand-in', commit: m.commits[1], why: 'no tag v0.1.0', approved: true });
});

test('the tag at the core commit and an Approved line: released', () => {
  const m = makeRepo('approved');
  git(m.repo, 'tag', 'v0.1.0', m.commits[1]);
  const r = findRelease(m.repo, VERSION);
  expect(r).toEqual({ kind: 'released', commit: m.commits[1], hash: m.hash });
});

test('the tag at the core commit but no Approved line: a stand-in', () => {
  const m = makeRepo('unapproved');
  git(m.repo, 'tag', 'v0.1.0', m.commits[1]);
  const r = findRelease(m.repo, VERSION);
  expect(r).toMatchObject({
    kind: 'stand-in',
    commit: m.commits[1],
    hash: m.hash,
    why: 'the 0.1.0 entry has no Approved line',
    approved: false,
  });
});

test('the tag at another core: a stand-in at the right commit', () => {
  const m = makeRepo('approved');
  git(m.repo, 'tag', 'v0.1.0', m.commits[2]);
  const r = findRelease(m.repo, VERSION);
  expect(r).toMatchObject({
    kind: 'stand-in',
    commit: m.commits[1],
    hash: m.hash,
    why: "the tag v0.1.0 does not hold the change log's core",
    approved: true,
  });
});

test('a change log hash that no commit holds: none, with the hash shown', () => {
  const m = makeRepo('other-hash');
  const r = findRelease(m.repo, VERSION);
  expect(r).toEqual({ kind: 'none', problem: NONE_LINE(OTHER_HASH) });
});

test('no entry for the version: none', () => {
  const m = makeRepo('none');
  const r = findRelease(m.repo, VERSION);
  expect(r).toEqual({ kind: 'none', problem: 'no change log entry for 0.1.0 on main' });
});

test('a depth-1 clone of the no-tag repository: none, the unshallow line', () => {
  const m = makeRepo('unapproved');
  const clone = join(scratch, `clone-${++counter}`);
  git(scratch, 'clone', '-q', '--depth', '1', `file://${m.repo}`, clone);
  const r = findRelease(clone, VERSION);
  expect(r).toEqual({ kind: 'none', problem: NONE_LINE(m.hash) });
});

test('it leaves the repository as it was: no new tag, same branch tip', () => {
  const m = makeRepo('unapproved');
  const tagsBefore = git(m.repo, 'tag', '--list');
  const tipBefore = git(m.repo, 'rev-parse', 'refs/heads/main');
  findRelease(m.repo, VERSION);
  expect(git(m.repo, 'tag', '--list')).toBe(tagsBefore);
  expect(git(m.repo, 'rev-parse', 'refs/heads/main')).toBe(tipBefore);
});

test('prefers the commit that wrote the hash', () => {
  const repo = join(scratch, `repo-${++counter}`);
  mkdirSync(join(repo, 'core'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  const commits: string[] = [];
  const commit = (n: string, log: string, amend = false) => {
    writeFileSync(join(repo, 'core', 'a.mjs'), `export const n = '${n}';\n`);
    writeFileSync(join(repo, 'VERSION'), `${VERSION}\n`);
    writeFileSync(join(repo, 'CHANGELOG.md'), log);
    git(repo, 'add', 'core/a.mjs', 'VERSION', 'CHANGELOG.md');
    if (amend) git(repo, 'commit', '-q', '--amend', '-m', `core ${n}`);
    else git(repo, 'commit', '-q', '-m', `core ${n}`);
    return git(repo, 'rev-parse', 'HEAD');
  };
  commits.push(commit('1', 'placeholder\n'));
  commit('2', 'placeholder\n');
  const hash = hashEntries(treeEntries(repo, 'HEAD', { scope: true }).entries).hash as string;
  commits.push(commit('2', changelog('unapproved', hash), true));
  commits.push(commit('3', changelog('unapproved', hash)));
  commits.push(commit('2', changelog('unapproved', hash)));
  const r = findRelease(repo, VERSION);
  expect(r).toMatchObject({ kind: 'stand-in', commit: commits[1], hash });
  expect(commits[3]).not.toBe(commits[1]);
});

test('is quick on this repository', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const top = git(here, 'rev-parse', '--show-toplevel');
  const started = Date.now();
  const r = findRelease(top, VERSION);
  const took = Date.now() - started;
  expect(['stand-in', 'released']).toContain(r.kind);
  expect(took).toBeLessThan(30_000);
}, 60_000);

// A clone that has only refs/remotes/origin/main and a detached HEAD, as on a pull-request runner.
function originOnlyClone(from: string): string {
  const to = join(scratch, `origin-only-${++counter}`);
  git(scratch, 'clone', '-q', '--no-local', from, to);
  git(to, 'checkout', '-q', '--detach');
  git(to, 'branch', '-q', '-D', 'main');
  // A pull-request checkout: HEAD is a commit that is not main's tip.
  git(to, 'commit', '--allow-empty', '-q', '-m', 'pr');
  return to;
}

test('a clone with only origin/main and a detached HEAD gives the same result as the original', () => {
  const m = makeRepo('unapproved');
  const c = originOnlyClone(m.repo);
  expect(git(c, 'for-each-ref', 'refs/heads')).toBe('');
  expect(findRelease(c, VERSION)).toEqual(findRelease(m.repo, VERSION));
  expect(findRelease(c, VERSION)).toMatchObject({ kind: 'stand-in', commit: m.commits[1], hash: m.hash });
});

test('a repository with neither main nor origin/main: none, in one plain sentence', () => {
  const repo = join(scratch, `trunk-${++counter}`);
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'trunk');
  writeFileSync(join(repo, 'CHANGELOG.md'), 'x\n');
  git(repo, 'add', 'CHANGELOG.md');
  git(repo, 'commit', '-q', '-m', 'one');
  expect(findRelease(repo, VERSION)).toEqual({
    kind: 'none',
    problem: `neither main nor origin/main is in ${repo}; fetch it first: git fetch origin main:refs/remotes/origin/main`,
  });
  expect(findTrunk(repo)).toBeNull();
});

test('messages name the trunk used: origin/main when only origin/main is there', () => {
  const none = originOnlyClone(makeRepo('none').repo);
  expect(findRelease(none, VERSION)).toEqual({ kind: 'none', problem: 'no change log entry for 0.1.0 on origin/main' });
  const lacking = makeRepo('other-hash');
  expect(findRelease(originOnlyClone(lacking.repo), VERSION)).toEqual({
    kind: 'none',
    problem: NONE_LINE(OTHER_HASH).replace('commit on main', 'commit on origin/main'),
  });
});

test('findTrunk: main first, else origin/main', () => {
  const m = makeRepo('unapproved');
  const both = join(scratch, `both-${++counter}`);
  git(scratch, 'clone', '-q', '--no-local', m.repo, both);
  expect(findTrunk(both)).toBe('refs/heads/main');
  expect(findTrunk(originOnlyClone(m.repo))).toBe('refs/remotes/origin/main');
});

test('findTrunk: a tag refs/heads/main with no branch main is no trunk', () => {
  const repo = join(scratch, `trunk-${++counter}`);
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'trunk');
  writeFileSync(join(repo, 'CHANGELOG.md'), 'x\n');
  git(repo, 'add', 'CHANGELOG.md');
  git(repo, 'commit', '-q', '-m', 'one');
  git(repo, 'update-ref', 'refs/tags/refs/heads/main', 'HEAD');
  expect(findTrunk(repo)).toBeNull();
});

test('findTrunk: a tag refs/heads/main does not hide origin/main', () => {
  const c = originOnlyClone(makeRepo('unapproved').repo);
  git(c, 'update-ref', 'refs/tags/refs/heads/main', 'HEAD');
  expect(findTrunk(c)).toBe('refs/remotes/origin/main');
});
