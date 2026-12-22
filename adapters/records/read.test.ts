import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanNote } from './clean.ts';
import { mapRecords } from './map.ts';
import { readFolder } from './read.ts';
import { commitProject, fixtureFiles, kitGit, memoryTree, snapshot } from './test-kit.ts';

const NOW = new Date('2026-12-21T09:00:00.123Z');
const AT = NOW.toISOString();

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

// A project made by the kit; its temporary root is removed when the file ends.
function project(files: Map<string, string> = fixtureFiles('busy')): string {
  const repo = commitProject(files);
  roots.push(dirname(repo));
  return repo;
}

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'records-read-'));
  roots.push(root);
  return root;
}

const git = kitGit;

const mainOf = (repo: string): string => git(repo, 'rev-parse', 'refs/heads/main');

function expected(repo: string, files: Map<string, string> = fixtureFiles('busy')) {
  return mapRecords(memoryTree(files), { commit: mainOf(repo), at: AT });
}

function refused(folder: string): string {
  const r = readFolder(folder, NOW);
  if (!('refusal' in r)) throw new Error('not refused');
  return r.refusal;
}

describe('reading a committed project', () => {
  it('gives the mapping of the same files, with the commit of refs/heads/main', () => {
    const repo = project();
    const r = readFolder(repo, NOW);
    expect(r).toEqual(expected(repo));
    expect('display' in r && r.display.built.commit).toBe(mainOf(repo));
  });

  it('does not show an uncommitted edit or an untracked new brief', () => {
    const repo = project();
    const want = expected(repo);
    const edited = join(repo, 'docs/product/briefs/rope-order.md');
    writeFileSync(edited, readFileSync(edited, 'utf8').replace(/(### T\d+: )/, '$1Changed '));
    writeFileSync(join(repo, 'docs/product/briefs/new-brief.md'), readFileSync(join(repo, 'docs/product/briefs/rope-test.md'), 'utf8').replace('rope-test', 'new-brief'));
    expect(readFolder(repo, NOW)).toEqual(want);
  });

  it('leaves the folder as it was, every path of it', () => {
    const repo = project();
    const before = snapshot(repo);
    readFolder(repo, NOW);
    expect(snapshot(repo)).toEqual(before);
  });

  it('is not changed by a tag named main on another commit', () => {
    const repo = project();
    const want = expected(repo);
    git(repo, 'checkout', '-q', '-b', 'other');
    writeFileSync(join(repo, 'other.txt'), 'other\n');
    git(repo, 'add', '--', 'other.txt');
    git(repo, 'commit', '-q', '-m', 'on other');
    git(repo, 'tag', 'main', 'other');
    git(repo, 'checkout', '-q', 'main');
    expect(git(repo, 'rev-parse', 'refs/tags/main')).not.toBe(mainOf(repo));
    expect(readFolder(repo, NOW)).toEqual(want);
  });
});

describe('refusals, one line each', () => {
  const oneLine = (s: string): void => {
    expect(s).not.toMatch(/[\r\n]/);
  };

  it('a missing path', () => {
    const f = join(scratch(), 'nowhere');
    expect(refused(f)).toBe(`${f}: not a folder`);
  });

  it('a missing path whose name holds a newline is named cleaned, on one line', () => {
    const f = join(scratch(), 'bad' + String.fromCharCode(10) + 'name');
    const line = refused(f);
    expect(line).toBe(`${cleanNote(f)}: not a folder`);
    oneLine(line);
  });

  it('a file', () => {
    const f = join(scratch(), 'a-file.txt');
    writeFileSync(f, 'text\n');
    expect(refused(f)).toBe(`${f}: not a folder`);
  });

  it('a subfolder of the repository', () => {
    const repo = project();
    const f = join(repo, 'docs');
    expect(refused(f)).toBe(`${f}: not the top folder of a git repository`);
  });

  it('a folder in no repository', () => {
    const f = scratch();
    expect(refused(f)).toBe(`${f}: not the top folder of a git repository`);
  });

  it('a bare repository', () => {
    const f = join(scratch(), 'bare.git');
    git(dirname(f), 'init', '-q', '--bare', '-b', 'main', f);
    expect(refused(f)).toBe(`${f}: not the top folder of a git repository`);
  });

  it('a repository with no main', () => {
    const repo = project();
    git(repo, 'branch', '-m', 'main', 'trunk');
    expect(refused(repo)).toBe(`${repo}: no branch main`);
  });

  it('a repository whose main has no project file', () => {
    const repo = project(new Map([['README.md', 'made-up notes\n']]));
    const line = refused(repo);
    expect(line.startsWith(`${repo}: not a project on the core at main: `)).toBe(true);
    oneLine(line);
  });

  it('a repository with one record blob object removed: main cannot be read, no git output', () => {
    const repo = project();
    const id = git(repo, 'rev-parse', 'refs/heads/main:docs/product/briefs/rope-order.md');
    unlinkSync(join(repo, '.git/objects', id.slice(0, 2), id.slice(2)));
    const line = refused(repo);
    expect(line).toBe(`${repo}: main cannot be read`);
  });

  it('a repository with remote.origin.promisor true is refused as a partial clone', () => {
    const repo = project();
    git(repo, 'config', 'remote.origin.promisor', 'true');
    const before = snapshot(repo);
    expect(refused(repo)).toBe(`${repo}: a partial clone; its records may not all be here`);
    expect(snapshot(repo)).toEqual(before);
  });

  it('extensions.partialClone set by hand is refused as a partial clone, left as it was', () => {
    const repo = project();
    git(repo, 'config', 'extensions.partialClone', 'origin');
    const before = snapshot(repo);
    expect(refused(repo)).toBe(`${repo}: a partial clone; its records may not all be here`);
    expect(snapshot(repo)).toEqual(before);
  });

  const PROMISORS: [string, string][] = [
    ['a bare promisor line with no value', '[remote "origin"]\n\tpromisor\n'],
    ['promisor = 2', '[remote "origin"]\n\tpromisor = 2\n'],
    ['a remote named a=b with promisor = true', '[remote "a=b"]\n\tpromisor = true\n'],
    ['promisor = maybe', '[remote "origin"]\n\tpromisor = maybe\n'],
    ['a hand-written [remote] section with promisor = true', '[remote]\n\tpromisor = true\n'],
    ['a remote with an empty name (remote..promisor) and promisor = true', '[remote ""]\n\tpromisor = true\n'],
    ['partialclonefilter = blob:none on origin with no promisor', '[remote "origin"]\n\tpartialclonefilter = blob:none\n'],
    ['PartialCloneFilter in another letter case', '[remote "origin"]\n\tPartialCloneFilter = blob:none\n'],
    ['a bare partialclonefilter line with no value', '[remote "origin"]\n\tpartialclonefilter\n'],
  ];
  for (const [name, lines] of PROMISORS) {
    it(`${name} is refused as a partial clone, left as it was`, () => {
      const repo = project();
      appendFileSync(join(repo, '.git/config'), lines);
      const before = snapshot(repo);
      expect(refused(repo)).toBe(`${repo}: a partial clone; its records may not all be here`);
      expect(snapshot(repo)).toEqual(before);
    });
  }

  it('promisor = off is read normally', () => {
    const repo = project();
    appendFileSync(join(repo, '.git/config'), '[remote "origin"]\n\tpromisor = off\n');
    expect(readFolder(repo, NOW)).toEqual(expected(repo));
  });

  it('a configuration git cannot parse is refused as main cannot be read', () => {
    const repo = project();
    appendFileSync(join(repo, '.git/config'), '[broken\n');
    expect(refused(repo)).toBe(`${repo}: main cannot be read`);
  });

  it('a partial clone is refused and left as it was', () => {
    const root = scratch();
    const src = join(root, 'src');
    const clone = join(root, 'clone');
    git(root, 'init', '-q', '-b', 'main', src);
    for (const [path, text] of fixtureFiles('busy')) {
      mkdirSync(dirname(join(src, path)), { recursive: true });
      writeFileSync(join(src, path), text);
    }
    git(src, 'add', '--', ...fixtureFiles('busy').keys());
    git(src, 'commit', '-q', '-m', 'made-up records');
    git(src, 'config', 'uploadpack.allowFilter', 'true');
    git(root, 'clone', '-q', '--no-local', '--no-checkout', '--filter=blob:none', `file://${src}`, clone);
    const before = snapshot(clone);
    expect(refused(clone)).toBe(`${clone}: a partial clone; its records may not all be here`);
    expect(snapshot(clone)).toEqual(before);
  });
});

describe('the same folder by other names', () => {
  it('a symbolic link to the top folder', () => {
    const repo = project();
    const link = join(scratch(), 'link');
    symlinkSync(repo, link);
    expect(readFolder(link, NOW)).toEqual(expected(repo));
  });

  it('a path with .. that resolves to it', () => {
    const repo = project();
    const odd = `${repo}/docs/..`;
    expect(readFolder(odd, NOW)).toEqual(expected(repo));
  });

  it('a top folder whose name has a space', () => {
    const repo = project();
    const spaced = join(dirname(repo), 'my project');
    renameSync(repo, spaced);
    expect(readFolder(spaced, NOW)).toEqual(expected(spaced));
  });

  const probe = scratch();
  const sample = join(probe, 'CaseProbe');
  mkdirSync(sample);
  const ignoresCase = existsSync(join(probe, 'caseprobe'));

  it.skipIf(!ignoresCase)(
    'the top folder in upper case reads the same (skipped when the file system is case-sensitive)',
    () => {
      const repo = project();
      const shouted = join(dirname(repo), basename(repo).toUpperCase());
      expect(readFolder(shouted, NOW)).toEqual(expected(repo));
    },
  );
});

describe('a repository of another object format', () => {
  const root = scratch();
  const repo = join(root, 'sha256-project');
  let made = false;
  try {
    git(root, 'init', '-q', '--object-format=sha256', '-b', 'main', repo);
    for (const [path, text] of fixtureFiles('quiet')) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    git(repo, 'add', '--', ...fixtureFiles('quiet').keys());
    git(repo, 'commit', '-q', '-m', 'made-up records');
    made = true;
  } catch {
    made = false;
  }

  it.skipIf(!made)('is refused with the SHA-1 line (skipped where git cannot make a sha256 repository)', () => {
    expect(refused(repo)).toBe(`${repo}: main's commit is not 40 characters; the display takes a SHA-1 commit`);
  });
});
