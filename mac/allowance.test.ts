import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAllowance } from './allowance.ts';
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

test('values outside 0 to 100 throw and write nothing', () => {
  expect(() => runAllowance(101, new Date(), spool)).toThrow();
  expect(() => runAllowance(-1, new Date(), spool)).toThrow();
  expect(() => runAllowance(Number.NaN, new Date(), spool)).toThrow();
  expect(existsSync(join(spool, 'allowance.json'))).toBe(false);
});

test('42 writes { usedPercent, at }', () => {
  const now = new Date('2026-12-02T09:00:00Z');
  runAllowance(42, now, spool);
  expect(JSON.parse(readFileSync(join(spool, 'allowance.json'), 'utf8'))).toEqual({ usedPercent: 42, at: now.toISOString() });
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

test('a build carries the allowance in usage, and keeps one older than 8 days with its own time', async () => {
  const repo = repoWithStatus();
  const projects = mkdtempSync(join(tmpdir(), 'wideawake-projects-'));
  runAllowance(42, new Date('2026-12-02T08:00:00Z'), spool);
  const o = { project: adapterName, repo, projectsDir: projects };
  await runBuild({ ...o, now: new Date('2026-12-02T09:00:00Z') });
  let d = JSON.parse(readFileSync(join(spool, 'display.json'), 'utf8'));
  expect(d.usage.allowance).toEqual({ usedPercent: 42, at: '2026-12-02T08:00:00.000Z' });
  await runBuild({ ...o, now: new Date('2026-12-11T09:00:00Z') });
  d = JSON.parse(readFileSync(join(spool, 'display.json'), 'utf8'));
  expect(d.usage.allowance).toEqual({ usedPercent: 42, at: '2026-12-02T08:00:00.000Z' });
});

test('no 8-day boundary any more: exactly 8 days is kept, and so is a second more', async () => {
  const repo = repoWithStatus();
  const projects = mkdtempSync(join(tmpdir(), 'wideawake-projects-'));
  runAllowance(42, new Date('2026-12-02T09:00:00Z'), spool);
  const o = { project: adapterName, repo, projectsDir: projects };
  await runBuild({ ...o, now: new Date('2026-12-10T09:00:00Z') });
  expect(JSON.parse(readFileSync(join(spool, 'display.json'), 'utf8')).usage.allowance.usedPercent).toBe(42);
  await runBuild({ ...o, now: new Date('2026-12-10T09:00:01Z') });
  expect(JSON.parse(readFileSync(join(spool, 'display.json'), 'utf8')).usage.allowance).toEqual({ usedPercent: 42, at: '2026-12-02T09:00:00.000Z' });
});
