// The example takes its record and its commit from one main, by the rule every adapter can import.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from './index.ts';
import { DEV_TOOLS } from '../../../core/scripts/test/dev-tools.mjs';

const fixture = readFileSync(join(import.meta.dirname, 'fixtures', 'status.json'), 'utf8');
const first = /"question": "([^"]*)"/.exec(fixture)![1]!;
const OTHER = 'A question of another commit';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A repository whose main holds the fixture, and a commit `other`, on no branch, that holds another question. */
function world() {
  const repo = mkdtempSync(join(tmpdir(), 'tea-main-'));
  made.push(repo);
  const git = (...args: string[]): string => execFileSync('/usr/bin/git', args, { cwd: repo, env: { PATH: '/usr/bin:/bin', HOME: repo, ...DEV_TOOLS }, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@example.invalid');
  mkdirSync(join(repo, 'docs', 'product'), { recursive: true });
  const put = (text: string): string => {
    writeFileSync(join(repo, 'docs', 'product', 'status.json'), text);
    git('add', 'docs/product/status.json');
    git('commit', '-q', '-m', 'status');
    return git('rev-parse', 'HEAD');
  };
  const main = put(fixture);
  const other = put(fixture.replace(first, OTHER));
  git('reset', '-q', '--hard', main);
  const run = () => build({ repo, now: new Date('2026-12-02T09:00:00Z'), news: { snapshot: null, lines: [] }, allowance: null, projectsDir: repo }).display;
  return { git, main, other, run };
}

function showsMain(display: ReturnType<ReturnType<typeof world>['run']>, main: string): void {
  expect(display.built.commit).toBe(main);
  expect(JSON.stringify(display)).toContain(first);
  expect(JSON.stringify(display)).not.toContain(OTHER);
}

it('a tag named main does not stand for the branch', () => {
  const w = world();
  w.git('tag', 'main', w.other);
  showsMain(w.run(), w.main);
});

it('a replacement of the commit is not read', () => {
  const w = world();
  w.git('replace', w.main, w.other);
  showsMain(w.run(), w.main);
});

it('main gone and a tag named refs/heads/main: nothing is built', () => {
  const w = world();
  w.git('update-ref', 'refs/tags/refs/heads/main', w.other);
  w.git('update-ref', '-d', 'refs/heads/main');
  expect(w.run).toThrow('refs/heads/main is not a commit');
});

it('a branch Main beside a packed main: nothing is built', () => {
  const w = world();
  w.git('pack-refs', '--all');
  w.git('update-ref', 'refs/heads/Main', w.other);
  expect(w.run).toThrow('refs/heads/main is not a commit');
});
