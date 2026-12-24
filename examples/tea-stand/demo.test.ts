import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDemo, standIn } from './demo.ts';
import type { Release } from './release.ts';
import { DEV_TOOLS } from '../../core/scripts/test/dev-tools.mjs';

// Core is plain JavaScript: loaded by a computed specifier, typed here, so tsc does not follow it.
const { treeEntries, hashEntries } = (await import(
  new URL('../../core/scripts/lib/version.mjs', import.meta.url).href
)) as {
  treeEntries: (repo: string, rev: string, opts: { scope: boolean }) => { entries: unknown };
  hashEntries: (entries: unknown) => { hash: string | null };
};

const here = dirname(fileURLToPath(import.meta.url));
const TOP = join(here, '..', '..');
const SCRIPT = join(TOP, 'scripts', 'demo');

let scratch = '';
let home = '';
let counter = 0;

const env = () => ({
  PATH: `/usr/bin:/bin:${dirname(process.execPath)}`,
  HOME: home,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Sam',
  GIT_COMMITTER_NAME: 'Sam',
  GIT_AUTHOR_EMAIL: '',
  GIT_COMMITTER_EMAIL: '',
  ...DEV_TOOLS,
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('/usr/bin/git', args, { cwd, env: env(), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

// A made-up repository whose change log names a core hash that no commit holds.
function makeRepoWithoutRelease(): string {
  const repo = join(scratch, `lacking-${++counter}`);
  mkdirSync(join(repo, 'core'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'core', 'a.mjs'), "export const n = '1';\n");
  writeFileSync(join(repo, 'VERSION'), '0.1.0\n');
  writeFileSync(
    join(repo, 'CHANGELOG.md'),
    `# Change log\n\n## 0.1.0 (2026-01-01)\nHash: sha256:${'ab'.repeat(32)}\n`,
  );
  git(repo, 'add', 'core/a.mjs', 'VERSION', 'CHANGELOG.md');
  git(repo, 'commit', '-q', '-m', 'core 1');
  return repo;
}

// A made-up repository that holds its release core but has no fetch script.
function makeRepoWithoutScripts(): string {
  const repo = join(scratch, `noscripts-${++counter}`);
  mkdirSync(join(repo, 'core'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'core', 'a.mjs'), "export const n = '1';\n");
  writeFileSync(join(repo, 'VERSION'), '0.1.0\n');
  writeFileSync(join(repo, 'CHANGELOG.md'), 'placeholder\n');
  git(repo, 'add', 'core/a.mjs', 'VERSION', 'CHANGELOG.md');
  git(repo, 'commit', '-q', '-m', 'core 1');
  const hash = hashEntries(treeEntries(repo, 'HEAD', { scope: true }).entries).hash as string;
  writeFileSync(join(repo, 'CHANGELOG.md'), `# Change log\n\n## 0.1.0 (2026-01-01)\nHash: ${hash}\n`);
  git(repo, 'add', 'CHANGELOG.md');
  git(repo, 'commit', '-q', '-m', 'change log');
  return repo;
}

function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function demoFolders(tmp: string): string[] {
  return readdirSync(tmp).filter((n) => n.startsWith('tea-stand-demo-'));
}

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'demo-test-'));
  home = join(scratch, 'home');
  mkdirSync(home);
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe('full runs', () => {
  test(
    'run A, in process, from a checkout that is not on main, with a hostile global git config',
    () => {
      const tmp = join(scratch, 'tmp-a');
      mkdirSync(tmp);
      const strangerHome = join(scratch, 'stranger-home');
      mkdirSync(strangerHome);
      const hostile = join(scratch, 'hostile-gitconfig');
      // A hook that refuses every commit, signing switched on, and a different default branch: none may reach the demo.
      const hooks = join(scratch, 'hostile-hooks');
      mkdirSync(hooks);
      writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n');
      chmodSync(join(hooks, 'pre-commit'), 0o755);
      writeFileSync(
        hostile,
        `[core]\n\thooksPath = ${hooks}\n[commit]\n\tgpgsign = true\n[init]\n\tdefaultBranch = trunk\n`,
      );

      // A stranger's clone of this repository, on a branch that is not main, with no local main.
      const from = join(scratch, 'stranger-clone');
      git(scratch, 'clone', '-q', '--no-local', TOP, from);
      git(from, 'switch', '-q', '-c', 'demo-test');
      if (git(from, 'branch', '--list', 'main') !== '') git(from, 'branch', '-q', '-D', 'main');
      // Whether this copy has a local main or only origin/main, the stranger's clone has origin/main.
      const topTrunk =
        spawnSync('/usr/bin/git', ['-C', TOP, 'rev-parse', '--verify', '-q', 'refs/heads/main^{commit}'], { env: env() }).status === 0
          ? 'refs/heads/main'
          : 'refs/remotes/origin/main';
      git(from, 'fetch', '-q', TOP, `+${topTrunk}:refs/remotes/origin/main`);

      // A stand-in is due unless the release is already tagged, at the change log's core, and approved
      // in the repository this test runs in. It is read here with git, not with the demo's own code.
      const log = git(from, 'show', 'refs/remotes/origin/main:CHANGELOG.md');
      const entry = log.split(/^## /m).find((e) => e.startsWith('0.1.0 (')) ?? '';
      const logHash = /^Hash: (sha256:[0-9a-f]{64})/m.exec(entry)?.[1];
      expect(logHash).toBeDefined();
      const tagged =
        git(from, 'tag', '--list', 'v0.1.0') !== '' &&
        hashEntries(treeEntries(from, 'refs/tags/v0.1.0', { scope: true }).entries).hash === logHash;
      const standInDue = !(tagged && /^Approved:[ \t]*\S/m.test(entry));

      const saved = { HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL };
      process.env.HOME = strangerHome;
      process.env.GIT_CONFIG_GLOBAL = hostile;
      const written: string[] = [];
      const children: string[] = [];
      const date = today();
      let result: ReturnType<typeof runDemo>;
      const started = Date.now();
      try {
        result = runDemo({
          from,
          tmp,
          today: date,
          write: (s) => written.push(s),
          onChild: (_cmd: string, out: string) => children.push(out),
        });
      } finally {
        process.env.HOME = saved.HOME;
        if (saved.GIT_CONFIG_GLOBAL === undefined) delete process.env.GIT_CONFIG_GLOBAL;
        else process.env.GIT_CONFIG_GLOBAL = saved.GIT_CONFIG_GLOBAL;
      }
      const took = Date.now() - started;
      const text = written.join('');

      expect(result.ok).toBe(true);
      expect(took).toBeLessThan(240_000);

      const marks = [
        'land: refused: land piece price-list: the row is "next", not agreed',
        `- Answer: Sam, "Agreed: one page, prices in pence.", ${date}`,
        'landed design price-list',
        'landed piece price-list',
        `Principal-words: price-list#T1: "Agreed: one page, prices in pence." (${date})`,
      ].map((m) => text.indexOf(m));
      for (const i of marks) expect(i).toBeGreaterThanOrEqual(0);
      for (let i = 1; i < marks.length; i++) expect(marks[i]).toBeGreaterThan(marks[i - 1]);

      const headings = [
        '== 1. A landing refused: the design was never agreed ==',
        "== 2. Sam's answer, recorded as a dated, numbered turn ==",
        '== 3. The landing goes through ==',
        '== 4. The dated trailer in git log ==',
      ].map((h) => text.indexOf(h));
      for (const i of headings) expect(i).toBeGreaterThanOrEqual(0);
      for (let i = 1; i < headings.length; i++) expect(headings[i]).toBeGreaterThan(headings[i - 1]);

      // Step 4 shows main's landings with all three dated trailers, newest first, and no side branch noise.
      const section = text.slice(text.indexOf('== 4. The dated trailer in git log =='));
      const trailers = [
        `Principal-words: price-list#T1: "Agreed: one page, prices in pence." (${date})`,
        `Principal-words: scope-prices#T1: "The price list and nothing else." (${date})`,
        `Principal-words: "Install it as read." (${date})`,
      ].map((t) => section.indexOf(t));
      for (const i of trailers) expect(i).toBeGreaterThanOrEqual(0);
      expect(trailers[1]).toBeGreaterThan(trailers[0]);
      expect(trailers[2]).toBeGreaterThan(trailers[1]);
      for (const line of section.split('\n')) {
        expect(line.startsWith('Rulings:')).toBe(false);
        expect(line).not.toContain('Merge branch');
      }

      // With a stand-in due, its notice comes before the first command line and the reminder after the
      // landing. With none due, neither is there.
      const notice = text.indexOf('so this demo makes a stand-in in its own copy only:');
      const reminder = text.search(/^Reminder: .*stand-in/m);
      if (standInDue) {
        expect(notice).toBeGreaterThanOrEqual(0);
        expect(notice).toBeLessThan(text.indexOf('\n$ '));
        expect(text).toContain("Every land line below is the 0.1.0 core's own output.");
        expect(reminder).toBeGreaterThan(text.indexOf('landed piece price-list'));
      } else {
        expect(notice).toBe(-1);
        expect(text).not.toContain("Every land line below is the 0.1.0 core's own output.");
        expect(reminder).toBe(-1);
      }

      // Shown command lines are the exact argv, with the run's own home, never ~.
      expect(text).toContain('$ git clone -q --no-local ');
      expect(text).toContain('$ git commit -q -m "Deny push and deploy to sessions"');
      const folderLines = text.split('\n').filter((l) => l.startsWith('$ ') && l.includes('.wideawake'));
      expect(folderLines.length).toBeGreaterThan(0);
      for (const l of folderLines) {
        expect(l).toContain(`${result.folder}/home/.wideawake`);
        expect(l).not.toContain('~/.wideawake');
      }

      // Every shown line that looks like the core's own is a line a child printed.
      const childLines = new Set(children.join('\n').split('\n'));
      for (const line of text.split('\n')) {
        if (line.startsWith('land:') || line.startsWith('landed')) expect(childLines.has(line)).toBe(true);
      }

      // Exactly one new folder; the stranger's own home is untouched.
      expect(demoFolders(tmp)).toHaveLength(1);
      expect(existsSync(result.folder)).toBe(true);
      expect(readdirSync(strangerHome)).toEqual([]);
    },
    300_000,
  );

});

describe('no full run', () => {
  // A clone with only refs/remotes/origin/main and a detached HEAD, as on a pull-request runner.
  function originOnly(src: string): string {
    const to = join(scratch, `origin-only-${++counter}`);
    git(scratch, 'clone', '-q', '--no-local', src, to);
    git(to, 'checkout', '-q', '--detach');
    git(to, 'branch', '-q', '-D', 'main');
    // A pull-request checkout: HEAD is a commit that is not main's tip.
    git(to, 'commit', '--allow-empty', '-q', '-m', 'pr');
    return to;
  }

  test("a source with only origin/main gets past step 0's trunk handling and its clone gets a main", () => {
    const origin = makeRepoWithoutRelease();
    const from = originOnly(origin);
    const tmp = join(scratch, `tmp-o-${++counter}`);
    mkdirSync(tmp);
    const written: string[] = [];
    const r = runDemo({ from, tmp, today: '2026-12-17', write: (s) => written.push(s) });
    const text = written.join('');
    expect(r.ok).toBe(false);
    expect(r.step).toBe(0);
    expect(text).not.toContain('no change log entry');
    expect(text).toContain('no release has been tagged yet');
    const clone = `${r.folder}/wideawake`;
    expect(git(clone, 'rev-parse', 'refs/heads/main')).toBe(git(origin, 'rev-parse', 'main'));
  });

  test('a source on a side branch that keeps its local main: the clone gets main by branch -f', () => {
    const from = makeRepoWithoutRelease();
    git(from, 'switch', '-q', '-c', 'side');
    const tmp = join(scratch, `tmp-s-${++counter}`);
    mkdirSync(tmp);
    const written: string[] = [];
    const r = runDemo({ from, tmp, today: '2026-12-17', write: (s) => written.push(s) });
    const text = written.join('');
    expect(r.step).toBe(0);
    expect(text).toContain('$ git branch -f main refs/remotes/origin/main');
    expect(git(`${r.folder}/wideawake`, 'rev-parse', 'refs/heads/main')).toBe(git(from, 'rev-parse', 'main'));
  });

  test('a tag origin/main at another commit: the clone still gets the main branch of the source', () => {
    const from = makeRepoWithoutRelease();
    git(from, 'switch', '-q', '-c', 'side');
    git(from, 'commit', '--allow-empty', '-q', '-m', 'side');
    git(from, 'tag', 'origin/main');
    const tmp = join(scratch, `tmp-t-${++counter}`);
    mkdirSync(tmp);
    const r = runDemo({ from, tmp, today: '2026-12-17', write: () => {} });
    expect(r.step).toBe(0);
    expect(git(`${r.folder}/wideawake`, 'rev-parse', 'refs/heads/main')).toBe(git(from, 'rev-parse', 'refs/heads/main'));
  });

  test('a tag refs/heads/main is not a branch: the clone still gets a main branch of its own', () => {
    const from = makeRepoWithoutRelease();
    git(from, 'switch', '-q', '-c', 'side');
    git(from, 'commit', '--allow-empty', '-q', '-m', 'side');
    git(from, 'update-ref', 'refs/tags/refs/heads/main', 'HEAD');
    const tmp = join(scratch, `tmp-m-${++counter}`);
    mkdirSync(tmp);
    const r = runDemo({ from, tmp, today: '2026-12-17', write: () => {} });
    expect(r.step).toBe(0);
    expect(git(`${r.folder}/wideawake`, 'for-each-ref', '--format=%(objectname)', 'refs/heads/main')).toBe(git(from, 'rev-parse', 'refs/heads/main^{commit}'));
  });

  test('a source with neither main nor origin/main stops at step 0 with one sentence', () => {
    const from = join(scratch, `trunk-${++counter}`);
    mkdirSync(from);
    git(from, 'init', '-q', '-b', 'trunk');
    writeFileSync(join(from, 'a.txt'), 'x\n');
    git(from, 'add', 'a.txt');
    git(from, 'commit', '-q', '-m', 'one');
    const tmp = join(scratch, `tmp-n-${++counter}`);
    mkdirSync(tmp);
    const written: string[] = [];
    const r = runDemo({ from, tmp, today: '2026-12-17', write: (s) => written.push(s) });
    const text = written.join('');
    const lines = text.trimEnd().split('\n');
    expect(r.ok).toBe(false);
    expect(r.step).toBe(0);
    expect(lines[lines.length - 2]).toBe(
      `neither main nor origin/main is in ${from}; fetch it first: git fetch origin main:refs/remotes/origin/main`,
    );
    // Only the sentence and the stop line show: no command line above them.
    expect(text).not.toContain('$ git');
    expect(lines.filter((l) => l.startsWith('$ '))).toEqual([]);
    expect(lines[lines.length - 1]).toBe(`demo stopped at step 0; the folder is kept: ${r.folder}`);
  });

  test('a clone without the 0.1.0 commit stops at step 0 with one line and keeps only its folder', () => {
    const from = makeRepoWithoutRelease();
    const tmp = join(scratch, 'tmp-c');
    mkdirSync(tmp);
    const written: string[] = [];
    const r = runDemo({ from, tmp, today: '2026-12-17', write: (s) => written.push(s) });
    const text = written.join('');
    expect(r.ok).toBe(false);
    expect(r.step).toBe(0);
    const lines = text.trimEnd().split('\n');
    expect(lines[lines.length - 2]).toBe(
      `no release has been tagged yet: no commit on main holds the core of 0.1.0 (sha256:${'ab'.repeat(32)}); in a shallow clone, run git fetch --unshallow`,
    );
    expect(lines[lines.length - 1]).toBe(`demo stopped at step 0; the folder is kept: ${r.folder}`);
    expect(demoFolders(tmp)).toHaveLength(1);
  });

  test('an unexpected failure stops at that step, shows its real output and exits 1', () => {
    const from = makeRepoWithoutScripts();
    const tmp = join(scratch, 'tmp-d');
    mkdirSync(tmp);
    const written: string[] = [];
    const r = runDemo({ from, tmp, today: '2026-12-17', write: (s) => written.push(s) });
    const text = written.join('');
    expect(r.ok).toBe(false);
    expect(r.step).toBe(1);
    expect(text).toContain('$ node');
    const lines = text.trimEnd().split('\n');
    expect(lines[lines.length - 1]).toBe(`demo stopped at step 1; the folder is kept: ${r.folder}`);
    // Every stop names what failed, in one line of the demo's own, before the stop line.
    expect(lines[lines.length - 2]).toMatch(/^demo: .*fetch\.mjs/);
  });

  test('a command that cannot start is reported as the demo\'s own line, not as child output', () => {
    const tmp = join(scratch, 'tmp-e');
    mkdirSync(tmp);
    const written: string[] = [];
    const children: string[] = [];
    const r = runDemo({
      from: join(scratch, 'no-such-folder'),
      tmp,
      today: '2026-12-17',
      write: (s) => written.push(s),
      onChild: (_c, out) => children.push(out),
    });
    const text = written.join('');
    expect(r.ok).toBe(false);
    expect(r.step).toBe(0);
    expect(text).toMatch(/^demo: could not start git branch --show-current: .+$/m);
    expect(children.join('')).not.toContain('could not start');
    expect(text.trimEnd().split('\n').pop()).toBe(`demo stopped at step 0; the folder is kept: ${r.folder}`);
  });

  test('scripts/demo x, through a symlink and from another working folder, prints the usage and exits 2', () => {
    const tmp = join(scratch, 'tmp-b');
    mkdirSync(tmp);
    const link = join(tmp, 'demo-link');
    symlinkSync(SCRIPT, link);
    const r = spawnSync(link, ['x'], {
      cwd: join(TOP, 'examples'),
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: tmp },
    });
    expect(r.status).toBe(2);
    expect(r.stdout + r.stderr).toContain('usage: scripts/demo');
    expect(demoFolders(tmp)).toEqual([]);
  });
});

describe('standIn', () => {
  const HASH = `sha256:${'cd'.repeat(32)}`;
  const COMMIT = 'abcdef1234567890abcdef1234567890abcdef12';
  const make = (why: string, approved: boolean): Release => ({ kind: 'stand-in', commit: COMMIT, hash: HASH, why, approved });
  const NO_TAG = 'no tag v0.1.0';
  const MISMATCH = "the tag v0.1.0 does not hold the change log's core";
  const NO_APPROVED = 'the 0.1.0 entry has no Approved line';
  const LAST = "Every land line below is the 0.1.0 core's own output.";

  test('no tag and no Approved line: the tag and the line', () => {
    const s = standIn(make(NO_TAG, false));
    expect([s.tag, s.line]).toEqual([true, true]);
    expect(s.notice[0]).toMatch(/^No release is tagged yet/);
    const body = s.notice.join('\n');
    expect(body).toContain('a tag v0.1.0 at abcdef1');
    expect(body).toContain(HASH);
    expect(body).toContain('Approved: demo stand-in, not the principal\'s (scripts/demo)');
    expect(s.notice[s.notice.length - 1]).toBe(LAST);
    expect(s.reminder).toContain('Approved line');
    expect(s.reminder).toContain('v0.1.0 tag');
  });

  test('no tag but already approved: the tag only, no second Approved line', () => {
    const s = standIn(make(NO_TAG, true));
    expect([s.tag, s.line]).toEqual([true, false]);
    const body = s.notice.join('\n');
    expect(body).toContain('a tag v0.1.0 at abcdef1');
    expect(body).not.toContain('Approved');
    expect(s.notice[s.notice.length - 1]).toBe(LAST);
    expect(s.reminder).toContain('v0.1.0 tag');
    expect(s.reminder).not.toContain('Approved');
  });

  test('a tag at another core, already approved: the tag only', () => {
    const s = standIn(make(MISMATCH, true));
    expect([s.tag, s.line]).toEqual([true, false]);
    expect(s.notice[0]).toMatch(/^The tag v0\.1\.0 does not hold the change log's core/);
    expect(s.notice.join('\n')).not.toContain('Approved');
    expect(s.reminder).not.toContain('Approved');
  });

  test('the tag is right but there is no Approved line: the line only', () => {
    const s = standIn(make(NO_APPROVED, false));
    expect([s.tag, s.line]).toEqual([false, true]);
    expect(s.notice[0]).toMatch(/^The 0\.1\.0 entry has no Approved line/);
    const body = s.notice.join('\n');
    expect(body).toContain('Approved: demo stand-in');
    expect(body).not.toContain('a tag v0.1.0 at');
    expect(s.reminder).toContain('Approved line');
    expect(s.reminder).not.toContain('v0.1.0 tag');
  });

  test('a real release: nothing is made, nothing is said', () => {
    expect(standIn({ kind: 'released', commit: COMMIT, hash: HASH })).toEqual({
      tag: false,
      line: false,
      notice: [],
      reminder: null,
    });
  });
});
