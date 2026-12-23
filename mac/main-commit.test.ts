import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { builtCommit, gitFolder, mainCommit } from './main-commit.ts';

const REFUSAL = /^main cannot be read$/;
const MiB = 1024 * 1024;

const base = mkdtempSync(join(tmpdir(), 'main-commit-'));
let n = 0;
const fresh = (): string => {
  const d = join(base, `d-${n++}`);
  mkdirSync(d);
  return d;
};

afterAll(() => rmSync(base, { recursive: true, force: true }));

// Made-up repositories are built with a real git that has no config of its own.
function git(repo: string, ...args: string[]): string {
  const r = spawnSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], {
    env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function makeRepo(branch = 'main', message = 'first'): string {
  const repo = fresh();
  git(repo, 'init', '-q', '-b', branch);
  git(repo, 'commit', '-q', '--allow-empty', '-m', message);
  return repo;
}

describe('mainCommit', () => {
  it('gives the commit of main', async () => {
    const repo = makeRepo();
    const commit = git(repo, 'rev-parse', 'refs/heads/main');
    expect(commit).toMatch(/^[0-9a-f]{40}$/);
    expect(await mainCommit(repo)).toBe(commit);
  });

  it('gives the commit of a packed main, with another branch checked out', async () => {
    const repo = makeRepo();
    const commit = git(repo, 'rev-parse', 'refs/heads/main');
    git(repo, 'checkout', '-q', '-b', 'other');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'second');
    git(repo, 'pack-refs', '--all');
    expect(await mainCommit(repo)).toBe(commit);
  });

  it('refuses a symbolic main', async () => {
    const repo = makeRepo('other');
    git(repo, 'symbolic-ref', 'refs/heads/main', 'refs/heads/other');
    await expect(mainCommit(repo)).rejects.toThrow(REFUSAL);
  });

  // Where the volume treats `main` and `MAIN` as one name, git lists the packed main and looks up the broken file.
  it.skipIf(!existsSync(base.replace('main-commit-', 'MAIN-COMMIT-')))('refuses a main that git lists and cannot look up', async () => {
    const repo = makeRepo();
    git(repo, 'pack-refs', '--all');
    expect(await mainCommit(repo)).toBe(git(repo, 'rev-parse', 'refs/heads/main'));
    writeFileSync(join(repo, '.git', 'refs', 'heads', 'MAIN'), 'not a commit\n');
    await expect(mainCommit(repo)).rejects.toThrow(REFUSAL);
  });

  it('refuses a missing main', async () => {
    await expect(mainCommit(makeRepo('other'))).rejects.toThrow(REFUSAL);
  });

  it('refuses a branch under the name main/', async () => {
    await expect(mainCommit(makeRepo('main/side'))).rejects.toThrow(REFUSAL);
  });

  it('refuses a main that is not a commit', async () => {
    const repo = makeRepo();
    git(repo, 'tag', '-a', '-m', 'note', 'note');
    writeFileSync(join(repo, '.git', 'refs', 'heads', 'main'), `${git(repo, 'rev-parse', 'refs/tags/note')}\n`);
    await expect(mainCommit(repo)).rejects.toThrow(REFUSAL);
  });

  it('refuses a .git that is a file', async () => {
    const repo = makeRepo();
    const moved = join(fresh(), 'git');
    renameSync(join(repo, '.git'), moved);
    writeFileSync(join(repo, '.git'), `gitdir: ${moved}\n`);
    await expect(mainCommit(repo)).rejects.toThrow(REFUSAL);
  });

  it('refuses a .git that is a link', async () => {
    const repo = makeRepo();
    const moved = join(fresh(), 'git');
    renameSync(join(repo, '.git'), moved);
    symlinkSync(moved, join(repo, '.git'));
    await expect(mainCommit(repo)).rejects.toThrow(REFUSAL);
  });

  it('refuses a relative path', async () => {
    const repo = relative(process.cwd(), makeRepo());
    await expect(mainCommit(repo)).rejects.toThrow(REFUSAL);
  });

  it('refuses a folder that is not there', async () => {
    await expect(mainCommit(join(base, 'missing'))).rejects.toThrow(REFUSAL);
  });

  it('ignores GIT_DIR in the environment', async () => {
    const repo = makeRepo();
    const other = makeRepo('main', 'another history');
    const saved = process.env['GIT_DIR'];
    process.env['GIT_DIR'] = join(other, '.git');
    try {
      expect(await mainCommit(repo)).toBe(git(repo, 'rev-parse', 'refs/heads/main'));
    } finally {
      if (saved === undefined) delete process.env['GIT_DIR'];
      else process.env['GIT_DIR'] = saved;
    }
  });
});

describe('builtCommit', () => {
  const COMMIT = '0123456789abcdef0123456789abcdef01234567';
  const display = (commit: unknown): string => JSON.stringify({ built: { commit, at: '2026-12-02T09:30:00Z' } });
  const file = (text: string): string => {
    const f = join(fresh(), 'display.json');
    writeFileSync(f, text);
    return f;
  };
  // Good JSON of an exact size: spaces after the value.
  const sized = (bytes: number): string => file(display(COMMIT).padEnd(bytes, ' '));

  it.each([COMMIT, COMMIT.slice(0, 7), COMMIT.slice(0, 12)])('gives %s', (commit) => {
    expect(builtCommit(file(display(commit)))).toBe(commit);
  });

  it('reads a file of 8 MiB', () => {
    expect(builtCommit(sized(8 * MiB))).toBe(COMMIT);
  });

  it('is null for a file over 8 MiB', () => {
    expect(builtCommit(sized(8 * MiB + 1))).toBeNull();
  });

  it('is null for a missing file', () => {
    expect(builtCommit(join(fresh(), 'display.json'))).toBeNull();
  });

  it('is null for a link to a good file', () => {
    const link = join(fresh(), 'display.json');
    symlinkSync(file(display(COMMIT)), link);
    expect(builtCommit(link)).toBeNull();
  });

  it('is null for a folder', () => {
    expect(builtCommit(fresh())).toBeNull();
  });

  // Opening a pipe nobody writes to would wait for ever.
  it('is null for a pipe, and does not wait', () => {
    const pipe = join(fresh(), 'display.json');
    expect(spawnSync('/usr/bin/mkfifo', [pipe]).status).toBe(0);
    expect(builtCommit(pipe)).toBeNull();
  });

  it.each([
    ['nothing', ''],
    ['not JSON', '{"built":'],
    ['null', 'null'],
    ['no built', '{}'],
    ['built null', '{"built":null}'],
    ['no commit', '{"built":{}}'],
    ['a number', display(1234567)],
    ['a list', display([COMMIT])],
    ['6 characters', display(COMMIT.slice(0, 6))],
    ['41 characters', display(`${COMMIT}8`)],
    ['capitals', display(COMMIT.toUpperCase())],
    ['not hex', display('g'.repeat(40))],
    ['a line end', display(`${COMMIT.slice(0, 7)}\n`)],
  ])('is null for a damaged file: %s', (_name, text) => {
    expect(builtCommit(file(text))).toBeNull();
  });
});

// One rule for the folder main can be read in, for mainCommit and for a caller that must say so before it asks.
describe('gitFolder', () => {
  it('gives the .git of a full path whose .git is a real folder, and mainCommit reads there', async () => {
    const repo = makeRepo();
    expect(gitFolder(repo)).toBe(join(repo, '.git'));
    expect(gitFolder(`${repo}/`)).toBe(join(repo, '.git'));
    expect(await mainCommit(repo)).toBe(git(repo, 'rev-parse', 'refs/heads/main'));
  });

  it.each([
    ['a folder inside a repository', (): string => {
      const sub = join(makeRepo(), 'sub');
      mkdirSync(sub);
      return sub;
    }],
    ['a relative path', (): string => relative(process.cwd(), makeRepo())],
    ['.', (): string => '.'],
    ['a .git that is a file', (): string => {
      const repo = fresh();
      git(repo, 'init', '-q', '-b', 'main', '--separate-git-dir', join(fresh(), 'kept.git'));
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'first');
      return repo;
    }],
    ['a .git that is a link', (): string => {
      const repo = fresh();
      symlinkSync(join(makeRepo(), '.git'), join(repo, '.git'));
      return repo;
    }],
  ])('is null for %s, which mainCommit refuses as before', async (_what, made) => {
    const repo = made();
    expect(gitFolder(repo)).toBeNull();
    await expect(mainCommit(repo)).rejects.toThrow(REFUSAL);
  });
});
