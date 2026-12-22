import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBuild } from './build.ts';

const root = join(import.meta.dirname, '..');
const adaptersDir = join(root, 'examples', 'adapters');
const adapterName = 'tea-stand';
const fixtureText = readFileSync(join(adaptersDir, adapterName, 'fixtures', 'status.json'), 'utf8');

let adaptersBefore: string | undefined;
beforeAll(() => {
  adaptersBefore = process.env['WIDEAWAKE_ADAPTERS'];
  process.env['WIDEAWAKE_ADAPTERS'] = adaptersDir;
});
afterAll(() => {
  if (adaptersBefore === undefined) delete process.env['WIDEAWAKE_ADAPTERS'];
  else process.env['WIDEAWAKE_ADAPTERS'] = adaptersBefore;
});

const git = (repo: string, ...args: string[]) =>
  execFileSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], {
    env: { PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
  });

function makeRepo(committed: string): string {
  const repo = mkdtempSync(join(tmpdir(), 'wideawake-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  mkdirSync(join(repo, 'docs', 'product'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'product', 'status.json'), committed);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'status');
  return repo;
}

it('wideawake build writes format 2 by default', async () => {
  const spool = mkdtempSync(join(tmpdir(), 'wideawake-spool-'));
  process.env['WIDEAWAKE_SPOOL'] = spool;
  try {
    const out = await runBuild({ project: adapterName, repo: makeRepo(fixtureText), now: new Date('2026-12-02T09:00:00Z'), projectsDir: mkdtempSync(join(tmpdir(), 'wideawake-projects-')) });
    expect('sha256' in out).toBe(true);
    const written = JSON.parse(readFileSync(join(spool, 'display.json'), 'utf8'));
    expect(written.format).toBe(2);
  } finally {
    delete process.env['WIDEAWAKE_SPOOL'];
  }
});
