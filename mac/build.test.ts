import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateDisplay } from '../format/display.ts';
import { runBuild } from './build.ts';
import { runAllowance } from './allowance.ts';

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
const NOW = new Date('2026-12-02T09:00:00Z');

const git = (repo: string, ...args: string[]) =>
  execFileSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], {
    env: { PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
  });

function makeRepo(committed: string, working?: string): string {
  const repo = mkdtempSync(join(tmpdir(), 'wideawake-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  mkdirSync(join(repo, 'docs', 'product'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'product', 'status.json'), committed);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'status');
  if (working !== undefined) writeFileSync(join(repo, 'docs', 'product', 'status.json'), working);
  return repo;
}

let spool: string;
let projects: string;
beforeEach(() => {
  spool = mkdtempSync(join(tmpdir(), 'wideawake-spool-'));
  projects = mkdtempSync(join(tmpdir(), 'wideawake-projects-'));
  process.env['WIDEAWAKE_SPOOL'] = spool;
});
afterEach(() => {
  delete process.env['WIDEAWAKE_SPOOL'];
});

const opts = (repo: string) => ({ project: adapterName, repo, now: NOW, projectsDir: projects });

test('reads the main branch, not the working tree', async () => {
  const other = fixtureText.replace(/"question": "[^"]*"/, '"question": "Working tree only"');
  const repo = makeRepo(fixtureText, other);
  const out = await runBuild(opts(repo));
  expect('sha256' in out).toBe(true);
  const written = readFileSync(join(spool, 'display.json'), 'utf8');
  expect(written).not.toContain('Working tree only');
  expect(written).toContain('Which tea first?');
});

test('two runs with the same --now give the same sha256 and the written file passes validateDisplay', async () => {
  const repo = makeRepo(fixtureText);
  const a = await runBuild(opts(repo));
  const b = await runBuild(opts(repo));
  expect(a).toEqual(b);
  expect('sha256' in a).toBe(true);
  const text = readFileSync(join(spool, 'display.json'), 'utf8');
  expect(validateDisplay(JSON.parse(text)).ok).toBe(true);
  expect(text).toBe(JSON.stringify(JSON.parse(text)));
  expect(existsSync(join(spool, 'news.json'))).toBe(true);
});

test('a phone number in the records gives findings and writes nothing', async () => {
  const bad = fixtureText.replace(/"question": "[^"]*"/, '"question": "Call 416 555 0187"');
  const repo = makeRepo(bad);
  const out = await runBuild(opts(repo));
  expect('findings' in out && out.findings.length > 0).toBe(true);
  expect(existsSync(join(spool, 'display.json'))).toBe(false);
  expect(existsSync(join(spool, 'news.json'))).toBe(false);
});

test('news lines land in their group, and an unknown group falls to the loose group', async () => {
  const repo = makeRepo(fixtureText);
  await runBuild(opts(repo));
  const file = JSON.parse(readFileSync(join(spool, 'news.json'), 'utf8'));
  file.lines.push({ group: 'no-such-group', day: '2026-12-01', text: 'Odd line.' });
  writeFileSync(join(spool, 'news.json'), JSON.stringify(file));
  const out = await runBuild(opts(repo));
  expect('sha256' in out).toBe(true);
  const display = JSON.parse(readFileSync(join(spool, 'display.json'), 'utf8'));
  const loose = display.groups.find((g: { id: string }) => g.id === 'loose');
  expect(loose.news.map((n: { text: string }) => n.text)).toContain('Odd line.');
});

test('a news.json that does not parse stops the build and is left as it was', async () => {
  const repo = makeRepo(fixtureText);
  writeFileSync(join(spool, 'news.json'), '{ not json');
  const out = await runBuild(opts(repo));
  expect('error' in out && out.error.includes('news.json')).toBe(true);
  expect(readFileSync(join(spool, 'news.json'), 'utf8')).toBe('{ not json');
  expect(existsSync(join(spool, 'display.json'))).toBe(false);
});

test.each([
  ['lines is not an array', { snapshot: null, lines: 'x' }],
  ['snapshot is a string', { snapshot: 'x', lines: [] }],
  ['a line lacks its text', { snapshot: null, lines: [{ group: 'a', day: '2026-12-01' }] }],
])('a news.json with the wrong shape (%s) stops the build and is not overwritten', async (_name, shape) => {
  const repo = makeRepo(fixtureText);
  const text = JSON.stringify(shape);
  writeFileSync(join(spool, 'news.json'), text);
  const out = await runBuild(opts(repo));
  expect('error' in out && out.error.includes('news.json')).toBe(true);
  expect(readFileSync(join(spool, 'news.json'), 'utf8')).toBe(text);
  expect(existsSync(join(spool, 'display.json'))).toBe(false);
});

test('usage that cannot be read gives usage: null', async () => {
  const repo = makeRepo(fixtureText);
  const notADir = join(projects, 'file');
  writeFileSync(notADir, 'x');
  const out = await runBuild({ ...opts(repo), projectsDir: notADir });
  expect('sha256' in out).toBe(true);
  expect(JSON.parse(readFileSync(join(spool, 'display.json'), 'utf8')).usage).toBeNull();
});
