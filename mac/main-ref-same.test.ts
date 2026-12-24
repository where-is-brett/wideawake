// The core is shipped alone, so it has its own copy of the rule for the commit of main. Here the two are held
// equal: the same calls to git, and the same states taken or refused. Every repository is a temp folder.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commitOfMain as core } from '../core/scripts/lib/main-ref.mjs';
import { commitOfMain as mac } from './main-commit.ts';

const base = mkdtempSync(join(tmpdir(), 'main-ref-same-'));
let n = 0;

afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(repo: string, ...args: string[]): string {
  const r = spawnSync('/usr/bin/git', ['-C', repo, ...args], {
    env: {
      PATH: '/usr/bin:/bin',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.invalid',
    },
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

const head = (repo: string): string => git(repo, 'rev-parse', 'HEAD').trim();

// main packed, and a loose second branch at the older commit under a name that differs in case only
const twin = (repo: string, older: string, name: string): void => {
  git(repo, 'pack-refs', '--all');
  mkdirSync(join(repo, '.git', 'refs', 'heads'), { recursive: true });
  writeFileSync(join(repo, '.git', 'refs', 'heads', name), `${older}\n`);
};

const STATES: [string, (repo: string, older: string) => void][] = [
  ['a plain main', () => {}],
  ['a packed main', (repo) => git(repo, 'pack-refs', '--all')],
  ['no main', (repo) => git(repo, 'branch', '-m', 'main', 'other')],
  ['a tag in its place', (repo, older) => {
    git(repo, 'tag', 'refs/heads/main', older);
    git(repo, 'branch', '-m', 'main', 'other');
  }],
  ['a tag main beside it', (repo, older) => git(repo, 'tag', 'main', older)],
  ['a symbolic main', (repo) => {
    git(repo, 'branch', 'other');
    git(repo, 'symbolic-ref', 'refs/heads/main', 'refs/heads/other');
  }],
  ['a second branch Main', (repo, older) => twin(repo, older, 'Main')],
  ['a broken MAIN beside a packed main', (repo) => twin(repo, 'not a commit', 'MAIN')],
  ['a branch main/deep and no main', (repo) => git(repo, 'branch', '-m', 'main', 'main/deep')],
  ['a main that is not a commit', (repo) => {
    git(repo, 'tag', '-a', '-m', 'note', 'note');
    writeFileSync(join(repo, '.git', 'refs', 'heads', 'main'), git(repo, 'rev-parse', 'refs/tags/note'));
  }],
];

const HAS_MAIN = new Set(['a plain main', 'a packed main']);

// What one copy of the rule asks of git and what it gives: a commit, or null for none or a refusal.
function asked(rule: (run: (args: string[]) => string) => string | null, repo: string): { calls: string[][]; commit: string | null } {
  const calls: string[][] = [];
  try {
    const commit = rule((args) => {
      calls.push([...args]);
      return git(repo, ...args);
    });
    return { calls, commit };
  } catch {
    return { calls, commit: null };
  }
}

it.each(STATES)('asks git the same and answers alike for %s', (what, bend) => {
  const repo = join(base, `d-${n++}`);
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main', '--object-format=sha1');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'first');
  const older = head(repo);
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'second');
  const newer = head(repo);
  bend(repo, older);
  const here = asked(core, repo);
  const there = asked(mac, repo);
  expect(here.commit).toBe(there.commit);
  expect(here.calls).toEqual(there.calls);
  // two nulls must not pass for a state that has a main
  if (HAS_MAIN.has(what)) expect(here.commit).toBe(newer);
});
