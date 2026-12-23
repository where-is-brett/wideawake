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

let spool: string;
beforeEach(() => {
  spool = mkdtempSync(join(tmpdir(), 'wideawake-spool-'));
  process.env['WIDEAWAKE_SPOOL'] = spool;
});
afterEach(() => {
  delete process.env['WIDEAWAKE_SPOOL'];
});

function repoWithStatus(): string {
  const repo = mkdtempSync(join(tmpdir(), 'wideawake-repo-'));
  const g = (...a: string[]) =>
    execFileSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { env: { PATH: '/usr/bin:/bin' } });
  g('init', '-q', '-b', 'main');
  mkdirSync(join(repo, 'docs', 'product'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'product', 'status.json'), fixtureText);
  g('add', '.');
  g('commit', '-q', '-m', 'status');
  return repo;
}

const NOW = new Date('2026-12-08T09:00:00Z');
async function allowanceFrom(file: unknown | string): Promise<unknown> {
  writeFileSync(join(spool, 'allowance.json'), typeof file === 'string' ? file : JSON.stringify(file));
  await runBuild({ project: adapterName, repo: repoWithStatus(), projectsDir: mkdtempSync(join(tmpdir(), 'wideawake-projects-')), now: NOW });
  return JSON.parse(readFileSync(join(spool, 'display.json'), 'utf8')).usage.allowance;
}

describe('an old allowance figure is kept, however old', () => {
  it('keeps one 9 days old, and one a year old, with its own time', async () => {
    expect(await allowanceFrom({ usedPercent: 42, at: '2026-11-29T09:00:00.000Z' })).toEqual({ usedPercent: 42, at: '2026-11-29T09:00:00.000Z' });
    expect(await allowanceFrom({ usedPercent: 3, at: '2025-12-08T09:00:00.000Z' })).toEqual({ usedPercent: 3, at: '2025-12-08T09:00:00.000Z' });
  });

  it('keeps one taken this very moment, and the bounds 0 and 100', async () => {
    expect(await allowanceFrom({ usedPercent: 0, at: NOW.toISOString() })).toEqual({ usedPercent: 0, at: NOW.toISOString() });
    expect(await allowanceFrom({ usedPercent: 100, at: '2026-01-01T00:00:00.000Z' })).toEqual({ usedPercent: 100, at: '2026-01-01T00:00:00.000Z' });
  });

  it('is given with at most two decimal places', async () => {
    const at = NOW.toISOString();
    for (const [from, to] of [[41.2025550143, 41.2], [41.199999999999996, 41.2], [12.345, 12.35], [0.001, 0], [99.999, 100], [41.25, 41.25]] as const) {
      expect(await allowanceFrom({ usedPercent: from, at })).toEqual({ usedPercent: to, at });
    }
  });

  it('still gives none for a time in the future, even a second ahead', async () => {
    expect(await allowanceFrom({ usedPercent: 42, at: '2026-12-08T09:00:01.000Z' })).toBeNull();
  });

  it('still gives none for an unparseable time, a percent outside 0 to 100, or a malformed file', async () => {
    expect(await allowanceFrom({ usedPercent: 42, at: 'last Tuesday' })).toBeNull();
    expect(await allowanceFrom({ usedPercent: 101, at: '2026-12-01T09:00:00.000Z' })).toBeNull();
    expect(await allowanceFrom({ usedPercent: -1, at: '2026-12-01T09:00:00.000Z' })).toBeNull();
    expect(await allowanceFrom({ usedPercent: '42', at: '2026-12-01T09:00:00.000Z' })).toBeNull();
    expect(await allowanceFrom({ usedPercent: 42 })).toBeNull();
    expect(await allowanceFrom('{ not json')).toBeNull();
  });
});
