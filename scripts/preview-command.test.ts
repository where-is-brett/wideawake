import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { commitProject, fixtureFiles, kitGit, largeProject } from '../adapters/records/test-kit.ts';

const root = join(import.meta.dirname, '..');
const script = join(root, 'scripts', 'preview');

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
function scratch(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'preview-cmd-')));
  roots.push(dir);
  return dir;
}
function committed(files: Map<string, string>): string {
  const repo = commitProject(files);
  roots.push(dirname(repo));
  return repo;
}
const FOLDER_LINE = 'scripts/preview: expected at most one project folder; PORT sets the port\n';
const PORT_LINE = 'scripts/preview: PORT must be a whole number from 1 to 65535\n';

function run(args: string[], port?: string, cwd?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.PORT;
  if (port !== undefined) env.PORT = port;
  return spawnSync(script, args, { encoding: 'utf8', timeout: 10000, env, ...(cwd !== undefined ? { cwd } : {}) });
}

function oneLine(text: string): boolean {
  return text.endsWith('\n') && text.trim().length > 0 && text.trimEnd().split('\n').length === 1;
}

describe('scripts/preview command', () => {
  test.each([['--help'], ['-h']])('%s prints one help line and exits 0', (flag) => {
    const r = run([flag]);
    expect(r.status).toBe(0);
    expect(oneLine(r.stdout)).toBe(true);
    expect(r.stdout).toContain('8788');
    expect(r.stdout).toContain('made-up');
    expect(r.stdout).toContain('folder');
    expect(r.stderr).toBe('');
  });

  test('the help holds no environment value: a PORT with a newline still gives the one fixed line', () => {
    const plain = run(['--help']);
    const r = run(['--help'], '1\n2');
    expect(r.status).toBe(0);
    expect(oneLine(r.stdout)).toBe(true);
    expect(r.stdout).toBe(plain.stdout);
    expect(r.stderr).toBe('');
  });

  test.each([
    [['-x']],
    [['']],
    [['a', 'b']],
    [['--help', 'x']],
    [['-h', '-h']],
    [['-x\nmore']],
    [['-\u001b[31m']],
  ])('%j is refused with the one fixed stderr line, exit 2', (args) => {
    const r = run(args);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(FOLDER_LINE);
  });

  test.each([['abc'], ['0'], ['70000'], ['08080'], ['-1'], ['80 80']])('PORT=%j with no argument is refused in its own words, exit 2', (port) => {
    const r = run([], port);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(PORT_LINE);
  });

  test('an empty PORT falls back to 8788: with a folder the run ends at the folder refusal', () => {
    const dir = scratch();
    const r = run([join(dir, 'some-folder')], '', dir);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(`${join(dir, 'some-folder')}: not a folder\n`);
  });

  test('a missing folder is refused with the adapter line, exit 1', () => {
    const dir = scratch();
    const folder = join(dir, 'nowhere');
    const r = run([folder], '8791', dir);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(`${folder}: not a folder\n`);
  });

  test('a folder in no repository is refused with the adapter line', () => {
    const dir = scratch();
    const r = run([dir], '8791', dir);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(`${dir}: not the top folder of a git repository\n`);
    expect(oneLine(r.stderr)).toBe(true);
  });

  test('a project without its project file is refused with one line naming the folder', () => {
    const files = fixtureFiles('quiet');
    files.delete('wideawake.yaml');
    const repo = committed(files);
    const r = run([repo], '8791', dirname(repo));
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr.startsWith(`${repo}: not a project on the core at main: `)).toBe(true);
    expect(oneLine(r.stderr)).toBe(true);
  });

  test('a display over 1 MiB is refused with the write path line, exit 1', () => {
    const repo = committed(largeProject());
    const r = run([repo], '8791', dirname(repo));
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('display refused (413): display is too large\n');
  });

  test('a file is refused as not a folder', () => {
    const dir = scratch();
    const file = join(dir, 'a-file.txt');
    writeFileSync(file, 'text\n');
    const r = run([file], '8791', dir);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(`${file}: not a folder\n`);
  });

  test('a subfolder of a committed project is refused as not the top folder', () => {
    const repo = committed(largeProject());
    const sub = join(repo, 'docs');
    const r = run([sub], '8791', dirname(repo));
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(`${sub}: not the top folder of a git repository\n`);
  });

  test('a committed project whose branch is not main is refused', () => {
    const repo = committed(largeProject());
    kitGit(repo, 'branch', '-m', 'main', 'trunk');
    const r = run([repo], '8791', dirname(repo));
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(`${repo}: no branch main\n`);
  });

  test('a folder name with a space is reached', () => {
    const repo = committed(largeProject());
    const spaced = join(dirname(repo), 'my project');
    renameSync(repo, spaced);
    const r = run([spaced], '8791', dirname(repo));
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('display refused (413): display is too large\n');
  });

  test('a symbolic link to a project is reached', () => {
    const repo = committed(largeProject());
    const dir = scratch();
    const link = join(dir, 'link');
    symlinkSync(repo, link);
    const r = run([link], '8791', dir);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('display refused (413): display is too large\n');
  });

  test('a relative folder is joined to the caller working folder, not the repository', () => {
    const dir = scratch();
    const r = run(['sub/none'], '8791', dir);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(`${join(dir, 'sub/none')}: not a folder\n`);
  });

  test('a relative path to a committed project from another folder reaches the project', () => {
    const repo = committed(largeProject());
    const other = scratch();
    const r = run([relative(other, repo)], '8791', other);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('display refused (413): display is too large\n');
  });

  test('the text holds each run line once, and no other exec node line', () => {
    const text = readFileSync(script, 'utf8');
    const a = 'exec node scripts/preview.ts --port "${PORT:-8788}"';
    const count = (s: string) => text.split(s).length - 1;
    expect(count(a + '\n')).toBe(1);
    expect(count(a + ' "$folder"')).toBe(1);
    expect(text.split('\n').filter((l) => l.trimStart().startsWith('exec node'))).toHaveLength(2);
  });
});
