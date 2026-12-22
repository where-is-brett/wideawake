import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The shared hashing helper is plain JavaScript under core/, which this repository's type check must not read.
const dirHash = createRequire(import.meta.url)('../core/scripts/lib/version.mjs').dirHash as (
  dir: string,
  opts: { scope: boolean },
) => { hash: string | null; problems: string[] };

const CLI = path.resolve(import.meta.dirname, 'export.ts');
const GIT = '/usr/bin/git';
const GIT_ENV = { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

const AUTHOR = 'Example Person <person@example.com>';
const OTHER_AUTHOR = 'Another Person <another@example.org>';
const VERSION = '0.1.0';
const DAY_ONE = '2026-01-02T23:30:00-0500'; // the UTC day is the 3rd
const DAY_TWO = '2026-01-05T10:00:00+0000';
const DAY_EARLIER = '2026-01-01T10:00:00+0000';

const lists = {
  allow: ['core/', 'VERSION', 'CHANGELOG.md', 'demo/'],
  private: ['secret/'],
  words: ['quillbrook'],
  oldNames: ['oldnest'],
  hosts: ['ledger.quillbrook.example'],
  ids: ['0f1e2d3c-4b5a-4968-8776-655443322110'],
  labels: ['com.oldnest.courier'],
  zones: 'none',
};

const scratch = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'export-second-'));

function git(cwd: string, args: string[], extra?: Record<string, string>): string {
  return execFileSync(GIT, args, { cwd, env: { ...GIT_ENV, ...extra }, encoding: 'utf8' });
}

function versionHash(files: Record<string, string>): string {
  const copy = scratch();
  for (const [name, content] of Object.entries(files)) {
    if (name === 'VERSION' || name.startsWith('core/')) {
      fs.mkdirSync(path.dirname(path.join(copy, name)), { recursive: true });
      fs.writeFileSync(path.join(copy, name), content);
    }
  }
  const got = dirHash(copy, { scope: true });
  if (got.hash === null) throw new Error(got.problems.join('; '));
  return got.hash;
}

const unapproved = (hash: string): string => `# Change log\n\n## ${VERSION} (2026-01-02)\nHash: ${hash}\n`;
const changelog = (hash: string): string => `${unapproved(hash)}Approved: the maintainer, 2026-01-02\n`;

type Step = { files: Record<string, string | null>; date: string };

// A made-up repository: the first step is tagged v<VERSION>; a later step is the second source.
function makeRepo(first: Step, second: Step): { repo: string; second: string } {
  const repo = scratch();
  git(repo, ['init', '-q', '-b', 'main']);
  const who = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' };
  const apply = (step: Step, tag: boolean): void => {
    for (const [name, content] of Object.entries(step.files)) {
      const full = path.join(repo, name);
      if (content === null) {
        fs.rmSync(full, { force: true });
        continue;
      }
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    git(repo, ['add', '--all']);
    git(repo, ['commit', '-q', '-m', 'seed'], { ...who, GIT_AUTHOR_DATE: step.date, GIT_COMMITTER_DATE: step.date });
    if (tag) git(repo, ['tag', `v${VERSION}`]);
  };
  apply(first, true);
  apply(second, false);
  return { repo, second: git(repo, ['rev-parse', 'HEAD']).trim() };
}

const CORE = { 'core/x.mjs': 'export const x = 1;\n', VERSION: `${VERSION}\n` };
const LOG = changelog(versionHash(CORE));
const ONE: Step = { files: { ...CORE, 'CHANGELOG.md': LOG }, date: DAY_ONE };
const TWO: Step = { files: { 'demo/pin.txt': `pin ${VERSION}\n` }, date: DAY_TWO };

function run(repo: string, args: string[]): { status: number | null; out: string; err: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: scratch(), TMPDIR: os.tmpdir() },
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

const out = (): string => path.join(scratch(), 'out');
const listsFile = (): string => {
  const f = path.join(scratch(), 'lists.json');
  fs.writeFileSync(f, JSON.stringify(lists));
  return f;
};

function twoRun(src: { repo: string; second: string }, folder: string, author = AUTHOR, extra: string[] = []) {
  return run(src.repo, [VERSION, folder, '--author', author, '--lists', listsFile(), '--second', src.second, ...extra]);
}

const treeOf = (folder: string, rev: string): string => git(folder, ['rev-parse', `${rev}^{tree}`]).trim();
const treeLines = (text: string): string[] => text.split('\n').filter((l) => /^commit \d tree /.test(l));

describe('export --second', () => {
  it('makes two commits in order, the tag on the second, each tree its cleaned source', { timeout: 60_000 }, () => {
    const src = makeRepo(ONE, TWO);
    const o = out();
    const r = twoRun(src, o);
    expect(r.err).toBe('');
    expect(r.status).toBe(0);
    expect(git(o, ['rev-list', '--reverse', 'HEAD']).trim().split('\n')).toHaveLength(2);
    const [c1, c2] = git(o, ['rev-list', '--reverse', 'HEAD']).trim().split('\n');
    expect(git(o, ['rev-parse', `${c2}^`]).trim()).toBe(c1);
    expect(git(o, ['rev-parse', `v${VERSION}^{commit}`]).trim()).toBe(c2);
    expect(git(o, ['for-each-ref', '--format=%(refname)']).trim().split('\n').sort()).toEqual(['refs/heads/main', `refs/tags/v${VERSION}`]);
    expect(git(o, ['ls-tree', '-r', '--name-only', c1]).trim().split('\n')).toEqual(['CHANGELOG.md', 'VERSION', 'core/x.mjs']);
    expect(git(o, ['ls-tree', '-r', '--name-only', c2]).trim().split('\n')).toEqual(['CHANGELOG.md', 'VERSION', 'core/x.mjs', 'demo/pin.txt']);
    expect(git(o, ['show', `${c2}:demo/pin.txt`])).toBe(`pin ${VERSION}\n`);
    expect(git(o, ['log', '--format=%an <%ae>|%cn <%ce>|%at|%B', '-2', '--reverse'], {})).toContain(`${AUTHOR}|${AUTHOR}|1767398400|Wideawake ${VERSION}`);
    expect(git(o, ['log', '-1', '--format=%at|%B'])).toBe(`${Date.UTC(2026, 0, 5) / 1000}|Wideawake ${VERSION}: change log\n\n`);
  });

  it('refuses a commit 2 that changes a file under core/', { timeout: 60_000 }, () => {
    const src = makeRepo(ONE, { files: { 'core/x.mjs': 'export const x = 2;\n', ...TWO.files }, date: DAY_TWO });
    const o = out();
    const r = twoRun(src, o);
    expect(r.status).toBe(1);
    expect(r.out).toContain('commit 2 changes core/x.mjs');
    expect(fs.existsSync(o)).toBe(false);
  });

  it('refuses a commit 2 that changes VERSION', { timeout: 60_000 }, () => {
    const src = makeRepo(ONE, { files: { VERSION: '0.1.1\n', ...TWO.files }, date: DAY_TWO });
    const r = twoRun(src, out());
    expect(r.status).toBe(1);
    expect(r.out).toContain('commit 2 changes VERSION');
  });

  it('refuses a commit 2 whose change log lacks the entry', { timeout: 60_000 }, () => {
    const src = makeRepo(ONE, { files: { 'CHANGELOG.md': '# Change log\n', ...TWO.files }, date: DAY_TWO });
    const o = out();
    const r = twoRun(src, o);
    expect(r.status).toBe(1);
    expect(r.out).toContain('CHANGELOG.md');
    expect(fs.existsSync(o)).toBe(true);
  });

  it("refuses a commit 2 whose entry has no Approved line: nobody could install that release", { timeout: 60_000 }, () => {
    const src = makeRepo(ONE, { files: { 'CHANGELOG.md': unapproved(versionHash(CORE)), ...TWO.files }, date: DAY_TWO });
    const o = out();
    const r = twoRun(src, o);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/commit 2:\n.*CHANGELOG\.md.*approval/);
    // Commit 1 was already made in the folder; no tag is.
    expect(git(o, ['tag', '--list'])).toBe('');
  });

  it('accepts a commit 1 without the change log entry when commit 2 holds it', { timeout: 60_000 }, () => {
    const src = makeRepo({ files: { ...ONE.files, 'CHANGELOG.md': '# Change log\n' }, date: DAY_ONE }, { files: { 'CHANGELOG.md': LOG, ...TWO.files }, date: DAY_TWO });
    const o = out();
    const r = twoRun(src, o);
    expect(r.err).toBe('');
    expect(r.status).toBe(0);
    expect(treeLines(r.out)).toHaveLength(2);
  });

  it('refuses a private word that is only in commit 2', { timeout: 60_000 }, () => {
    const src = makeRepo(ONE, { files: { 'demo/pin.txt': 'quillbrook\n' }, date: DAY_TWO });
    const r = twoRun(src, out());
    expect(r.status).toBe(1);
    expect(r.out).toContain('demo/pin.txt');
  });

  it('refuses a private word that is only in commit 1', { timeout: 60_000 }, () => {
    const src = makeRepo({ files: { ...ONE.files, 'demo/old.txt': 'quillbrook\n' }, date: DAY_ONE }, { files: { 'demo/old.txt': null, ...TWO.files }, date: DAY_TWO });
    const r = twoRun(src, out());
    expect(r.status).toBe(1);
    expect(r.out).toContain('demo/old.txt');
  });

  it('refuses a commit 2 whose day is earlier than commit 1', { timeout: 60_000 }, () => {
    const src = makeRepo(ONE, { ...TWO, date: DAY_EARLIER });
    const r = twoRun(src, out());
    expect(r.status).not.toBe(0);
    expect(r.out + r.err).toMatch(/earlier/);
  });

  it('prints the differing paths and both tree lines', { timeout: 60_000 }, () => {
    const src = makeRepo(ONE, TWO);
    const o = out();
    const r = twoRun(src, o);
    expect(r.out).toContain('two commits');
    expect(r.out).toContain('demo/pin.txt');
    const lines = treeLines(r.out);
    expect(lines).toEqual([
      `commit 1 tree ${treeOf(o, 'HEAD~1')}`,
      `commit 2 tree ${treeOf(o, 'HEAD')}`,
    ]);
  });

  it('checks --expect-trees: matching passes, a wrong hash refuses naming it, a wrong count refuses', { timeout: 60_000 }, () => {
    const src = makeRepo(ONE, TWO);
    const first = out();
    twoRun(src, first);
    const t1 = treeOf(first, 'HEAD~1');
    const t2 = treeOf(first, 'HEAD');
    const ok = twoRun(src, out(), OTHER_AUTHOR, ['--expect-trees', `${t1},${t2}`]);
    expect(ok.status).toBe(0);
    const bad = '0'.repeat(40);
    const o = out();
    const wrong = twoRun(src, o, AUTHOR, ['--expect-trees', `${t1},${bad}`]);
    expect(wrong.status).toBe(1);
    expect(wrong.out + wrong.err).toContain('commit 2');
    expect(wrong.out + wrong.err).toContain(bad);
    expect(wrong.out + wrong.err).toContain(t2);
    expect(fs.existsSync(o)).toBe(true);
    const o2 = out();
    const count = twoRun(src, o2, AUTHOR, ['--expect-trees', t1]);
    expect(count.status).not.toBe(0);
    expect(fs.existsSync(o2)).toBe(false);
  });

  it('gives the same two tree hashes for two authors', { timeout: 60_000 }, () => {
    const src = makeRepo(ONE, TWO);
    const a = twoRun(src, out(), AUTHOR);
    const b = twoRun(src, out(), OTHER_AUTHOR);
    expect(treeLines(a.out)).toHaveLength(2);
    expect(treeLines(b.out)).toEqual(treeLines(a.out));
  });

  it('without --second the output is exactly today\'s', { timeout: 60_000 }, () => {
    const src = makeRepo(ONE, TWO);
    const o = out();
    const r = run(src.repo, [VERSION, o, '--author', AUTHOR, '--lists', listsFile()]);
    expect(r.status).toBe(0);
    expect(r.err).toBe('');
    expect(r.out).toBe(`exported v${VERSION} to ${o}: one commit, tag v${VERSION}, nothing pushed. Read the folder, then push it yourself.\n`);
    expect(git(o, ['rev-list', '--all']).trim().split('\n')).toHaveLength(1);
  });
});
