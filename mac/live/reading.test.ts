// What a copy may not read, over made-up repositories under the temporary folder.
import processes, { execFileSync } from 'node:child_process';
import fs, { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { denyRules, MAX_RULE_BYTES, READ_BYTES, refusedPaths, ruleFor, Unreadable, type Why } from './reading.ts';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'reading-')));
let n = 0;
const fresh = (): string => {
  const d = join(base, `d-${n++}`);
  mkdirSync(d);
  return d;
};
afterAll(() => rmSync(base, { recursive: true, force: true }));

const git = (cwd: string, args: string[], input?: string): string =>
  execFileSync('/usr/bin/git', args, { cwd, env: { PATH: '/usr/bin:/bin', HOME: base }, encoding: 'utf8', stdio: 'pipe', ...(input === undefined ? {} : { input }) });

function put(dir: string, ...names: string[]): void {
  for (const name of names) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), 'made up\n');
  }
}

/** A repository with these files on record. */
function repo(...names: string[]): string {
  const dir = fresh();
  git(dir, ['init', '-q', '--template=']);
  git(dir, ['config', 'user.name', 't']);
  git(dir, ['config', 'user.email', 't@example.invalid']);
  put(dir, 'seen.txt', ...names);
  git(dir, ['add', '--', 'seen.txt', ...names]);
  git(dir, ['commit', '-qm', 'made up']);
  return dir;
}

/** What is refused, from the folder, in order. */
function refused(folder: string): string[] {
  return refusedPaths(folder)
    .map((path) => {
      expect(path.startsWith(`${folder}/`)).toBe(true);
      return path.slice(folder.length + 1).normalize('NFC');
    })
    .sort();
}

function why(folder: string): Why | 'none' {
  try {
    refusedPaths(folder);
    return 'none';
  } catch (e) {
    if (!(e instanceof Unreadable)) throw e;
    // Nothing of a path goes into what the log will say.
    expect(e.message).toBe(e.word);
    return e.word;
  }
}

// --- what is not on record

it('refuses `.git` and nothing else where all is on record', () => {
  expect(refused(repo('kept/a.txt'))).toEqual(['.git/']);
});

it('refuses an ignored file and an untracked one', () => {
  const dir = repo('.gitignore');
  writeFileSync(join(dir, '.gitignore'), 'ignored.txt\n');
  put(dir, 'ignored.txt', 'untracked.txt');
  expect(refused(dir)).toEqual(['.git/', 'ignored.txt', 'untracked.txt']);
});

it('refuses an ignored folder and an untracked one as folders, and one that is empty', () => {
  const dir = repo('.gitignore', 'kept/a.txt');
  writeFileSync(join(dir, '.gitignore'), 'ignored/\n');
  put(dir, 'ignored/a.txt', 'ignored/deep/b.txt', 'untracked/deep/c.txt', 'kept/new.txt');
  mkdirSync(join(dir, 'empty'));
  expect(refused(dir)).toEqual(['.git/', 'empty/', 'ignored/', 'kept/new.txt', 'untracked/']);
});

it('leaves a file on record readable, changed or not, and one that is only staged', () => {
  const dir = repo('kept/a.txt');
  writeFileSync(join(dir, 'kept/a.txt'), 'changed\n');
  put(dir, 'staged.txt');
  git(dir, ['add', 'staged.txt']);
  expect(refused(dir)).toEqual(['.git/']);
});

it('refuses a worktree inside', () => {
  const dir = repo();
  git(dir, ['worktree', 'add', '-q', '-b', 'side', 'trees/side']);
  expect(refused(dir)).toEqual(['.git/', 'trees/']);
});

it('refuses a repository inside that is not on record, and one that is', () => {
  const dir = repo();
  for (const name of ['loose', 'held']) {
    mkdirSync(join(dir, name));
    git(join(dir, name), ['init', '-q', '--template=']);
    git(join(dir, name), ['config', 'user.name', 't']);
    git(join(dir, name), ['config', 'user.email', 't@example.invalid']);
    put(join(dir, name), 'f.txt');
    git(join(dir, name), ['add', 'f.txt']);
    git(join(dir, name), ['commit', '-qm', 'made up']);
  }
  git(dir, ['add', 'held']);
  expect(refused(dir)).toEqual(['.git/', 'held/', 'loose/']);
});

it('refuses `.git` as a file, where the lead is in a worktree', () => {
  const dir = repo('kept/a.txt');
  const tree = join(fresh(), 'tree');
  git(dir, ['worktree', 'add', '-q', '-b', 'side', tree]);
  put(tree, 'new.txt');
  expect(refused(tree)).toEqual(['.git', 'new.txt']);
});

it('looks only at its own folder where the lead is below the top of its repository', () => {
  const dir = repo('lead/a.txt', 'beside/b.txt');
  put(dir, 'lead/new.txt', 'beside/new.txt', 'lead/sub/c.txt', 'top-new.txt');
  expect(refused(join(dir, 'lead'))).toEqual(['new.txt', 'sub/']);
});

it('makes no rule for a link, on record or not, in or out: the program judges where it leads', () => {
  const dir = repo('kept/a.txt', '.gitignore');
  writeFileSync(join(dir, '.gitignore'), 'ignored.txt\n');
  put(dir, 'ignored.txt', 'loose/b.txt');
  symlinkSync('seen.txt', join(dir, 'in'));
  symlinkSync('kept', join(dir, 'in-folder'));
  symlinkSync('.', join(dir, 'top'));
  symlinkSync('ignored.txt', join(dir, 'to-refused'));
  symlinkSync(fresh(), join(dir, 'out'));
  symlinkSync('nowhere', join(dir, 'broken'));
  git(dir, ['add', 'in', 'in-folder', 'out', 'broken', 'top']);
  symlinkSync('seen.txt', join(dir, 'loose-link'));
  symlinkSync('..', join(dir, 'kept', 'up'));
  expect(refused(dir)).toEqual(['.git/', 'ignored.txt', 'loose/']);
});

it('names each file as it is, whatever signs its name holds', () => {
  const names = ['a b', ' lead', 'trail ', 'a*z', 'a?z', 'a[1]z', 'a{b,c}z', 'a(1)z', '!bang', '#hash', 'nl\nx', 'cr\rx', 'tab\tx', '*', '?', 'q"uo\'te', 'caf\u00e9', '\u00fcber', 'u\u2028x'];
  const dir = repo();
  put(dir, ...names, 'sp ace/[x]/f');
  expect(refused(dir)).toEqual(['.git/', 'sp ace/', ...names].sort());
});

it('refuses the folder above a name that no rule can hold', () => {
  const dir = repo('kept/a.txt', 'deep/er/a.txt');
  put(dir, 'kept/back\\slash', 'deep/er/fol\\der/f', 'plain.txt');
  expect(refused(dir)).toEqual(['.git/', 'deep/er/', 'kept/', 'plain.txt']);
});

it('makes nothing of such a name that is on record', () => {
  const dir = repo('back\\slash', 'kept/back\\slash');
  symlinkSync('seen.txt', join(dir, 'li\\nk'));
  git(dir, ['add', '-A']);
  expect(refused(dir)).toEqual(['.git/']);
});

it('starts no copy where such a name is in the lead\'s folder itself', () => {
  const dir = repo();
  put(dir, 'back\\slash');
  expect(why(dir)).toBe('lead folder');
});

it('starts no copy where the path of the lead\'s folder holds such a sign', () => {
  const dir = repo('a\\b/seen.txt');
  expect(why(join(dir, 'a\\b'))).toBe('lead folder');
});

it('starts no copy where the lead\'s folder is itself not on record', () => {
  const dir = repo('.gitignore');
  writeFileSync(join(dir, '.gitignore'), 'ignored/\n');
  put(dir, 'ignored/a.txt', 'loose/a.txt');
  expect([why(join(dir, 'ignored')), why(join(dir, 'loose'))]).toEqual(['lead folder', 'lead folder']);
});

it('looks anew at each asking: a file that leaves the record is refused at the next', () => {
  const dir = repo('later.txt', '.gitignore');
  expect(refused(dir)).toEqual(['.git/']);
  writeFileSync(join(dir, '.gitignore'), 'later.txt\n');
  git(dir, ['rm', '-q', '--cached', 'later.txt']);
  expect(refused(dir)).toEqual(['.git/', 'later.txt']);
});

it('is not led to another repository by the environment', () => {
  // The other repository does not have `own.txt` on record.
  const dir = repo('own.txt');
  put(dir, 'new.txt');
  const before = process.env['GIT_DIR'];
  process.env['GIT_DIR'] = join(repo(), '.git');
  try {
    expect(refused(dir)).toEqual(['.git/', 'new.txt']);
  } finally {
    if (before === undefined) delete process.env['GIT_DIR'];
    else process.env['GIT_DIR'] = before;
  }
});

// --- what stands where something else is on record

/** Takes what is on record away from the disk and puts files there. */
function instead(dir: string, name: string, ...names: string[]): void {
  rmSync(join(dir, name), { recursive: true });
  put(dir, ...names);
}
/** A link of these names, on record. */
function links(dir: string, ...names: string[]): void {
  for (const name of names) symlinkSync('../elsewhere', join(dir, name));
  git(dir, ['add', '--', ...names]);
}
/** Entries of a merge that is not finished: each on record for one side of it alone. */
function unmerged(dir: string, ...entries: [mode: string, name: string][]): void {
  const blob = git(dir, ['rev-parse', 'HEAD:seen.txt']).trim();
  git(dir, ['update-index', '--index-info'], entries.map(([mode, name]) => `${mode} ${blob} 2\t${name}\n`).join(''));
}

it.each([['ignored', '*\n'], ['untracked', '']])('refuses what stands where something else is on record, %s', (_name, ignores) => {
  const dir = repo('file', 'k/file', 'folder/a.txt');
  links(dir, 'link', 'k/link', 'k/one');
  mkdirSync(join(dir, '.git', 'info'));
  writeFileSync(join(dir, '.git', 'info', 'exclude'), ignores);
  instead(dir, 'file', 'file/new.txt');
  instead(dir, 'k/file', 'k/file/deep/new.txt');
  instead(dir, 'link', 'link/new.txt');
  instead(dir, 'k/link', 'k/link/new.txt');
  // A file where a link was: what it holds was never on record.
  instead(dir, 'k/one', 'k/one');
  instead(dir, 'folder', 'folder');
  expect(refused(dir)).toEqual(['.git/', 'file/', 'folder', 'k/file/', 'k/link/', 'k/one', 'link/']);
});

it('refuses the same in the middle of a merge, where git names none of it', () => {
  const dir = repo();
  unmerged(dir, ['100644', 'file'], ['120000', 'link'], ['120000', 'one'], ['100644', 'changed.txt']);
  put(dir, 'file/new.txt', 'link/new.txt', 'one', 'changed.txt');
  expect(refused(dir)).toEqual(['.git/', 'file/', 'link/', 'one']);
});

it('makes no rule for a link that stands where something else is on record', () => {
  const dir = repo('file', 'folder/a.txt', 'kept/a.txt');
  for (const name of ['file', 'folder']) {
    rmSync(join(dir, name), { recursive: true });
    symlinkSync('kept', join(dir, name));
  }
  expect(refused(dir)).toEqual(['.git/']);
});

it('refuses a pipe, which git never names', () => {
  const dir = repo('kept/deep/a.txt', 'was-a-file', 'gone/a.txt');
  for (const name of ['was-a-file', 'gone']) rmSync(join(dir, name), { recursive: true });
  mkdirSync(join(dir, 'loose'));
  for (const name of ['pipe', 'kept/pipe', 'kept/deep/pipe', 'was-a-file', 'loose/pipe']) execFileSync('/usr/bin/mkfifo', [join(dir, name)]);
  expect(refused(dir)).toEqual(['.git/', 'kept/deep/pipe', 'kept/pipe', 'loose/', 'pipe', 'was-a-file']);
});

it('looks at a repository whose index is sparse, where git gives advice beside its answer', () => {
  const dir = repo('in/a.txt', 'out/a.txt');
  git(dir, ['sparse-checkout', 'set', '--cone', '--sparse-index', 'in']);
  put(dir, 'out/new.txt');
  expect(refused(dir)).toEqual(['.git/', 'out/new.txt']);
});

it('starts no copy where the lead\'s folder stands where something else is on record', () => {
  const dir = repo('lib/seen.txt');
  links(dir, 'link');
  instead(dir, 'link', 'link/new.txt', 'link/deep/new.txt');
  unmerged(dir, ['100644', 'file']);
  put(dir, 'file/new.txt');
  // A repository inside that has lost its `.git`: git answers there for the one above, and names nothing.
  const inner = join(dir, 'inner');
  mkdirSync(inner);
  git(inner, ['init', '-q', '--template=']);
  git(inner, ['config', 'user.name', 't']);
  git(inner, ['config', 'user.email', 't@example.invalid']);
  put(inner, 'f.txt');
  git(inner, ['add', 'f.txt']);
  git(inner, ['commit', '-qm', 'made up']);
  git(dir, ['add', 'inner']);
  rmSync(join(inner, '.git'), { recursive: true });
  expect(['link', 'link/deep', 'file', 'inner', 'lib'].map((name) => why(join(dir, name)))).toEqual(['lead folder', 'lead folder', 'lead folder', 'lead folder', 'none']);
});

it('looks at a repository that has nothing on record yet', () => {
  const dir = fresh();
  git(dir, ['init', '-q', '--template=']);
  put(dir, 'new.txt');
  expect(refused(dir)).toEqual(['.git/', 'new.txt']);
});

// --- one spelling of the folder

/** Whether the disk of these rows does not tell capitals apart. */
const ONE_CASE = existsSync(base.toUpperCase());

it('gives whole paths by the real path of the folder, however it is spelled', () => {
  const dir = repo('kept/a.txt');
  put(dir, 'new.txt', 'loose/a.txt');
  const way = join(fresh(), 'way');
  symlinkSync(dir, way);
  const [above, own] = [dirname(dir), dir.slice(dirname(dir).length + 1)];
  const spelled = [dir, `${dir}/`, `${dir}//`, `${dir}/../${own}`, `${above}/./${own}`, `${above}//${own}`, way, ...(ONE_CASE ? [join(above, own.toUpperCase())] : [])];
  for (const folder of spelled) expect(refusedPaths(folder).sort()).toEqual([`${dir}/.git/`, `${dir}/loose/`, `${dir}/new.txt`]);
});

it('starts no copy where the folder has no real path', () => {
  const dir = fresh();
  symlinkSync('round', join(dir, 'about'));
  symlinkSync('about', join(dir, 'round'));
  expect(why(join(dir, 'round'))).toBe('lead folder');
});

// --- the folder that git works in

it.each<[string, (dir: string) => string]>([
  ['another folder', () => fresh()],
  ['a folder below', (dir) => join(dir, 'kept')],
  ['a folder whose name is the beginning of its own', (dir) => {
    mkdirSync(dir.slice(0, -1), { recursive: true });
    return dir.slice(0, -1);
  }],
])('starts no copy where git works in %s', (_name, where) => {
  const dir = repo('kept/a.txt');
  put(dir, 'new.txt');
  git(dir, ['config', 'core.worktree', where(dir)]);
  expect(why(dir)).toBe('no work tree');
});

it.skipIf(!ONE_CASE)('starts no copy where git has the folder in other capitals, and so names paths from the top', () => {
  const dir = repo('kept/a.txt');
  put(dir, 'kept/new.txt');
  git(dir, ['config', 'core.worktree', join(dirname(dir), dir.slice(dirname(dir).length + 1).toUpperCase())]);
  expect(why(join(dir, 'kept'))).toBe('no work tree');
});

it('looks at a folder whose path holds a line break, or letters in two parts', () => {
  for (const name of ['li\nne', 'le\u0301ad']) {
    const dir = join(fresh(), name);
    mkdirSync(dir);
    git(dir, ['init', '-q', '--template=']);
    put(dir, 'new.txt', `${name}/a.txt`, `${name}/new.txt`);
    git(dir, ['add', `${name}/a.txt`]);
    expect(refused(dir).filter((path) => !path.includes('/'))).toEqual(['new.txt']);
    expect(refused(join(dir, name))).toEqual(['new.txt']);
  }
});

it('starts no copy in a repository inside that was moved by hand, whose git folder names the old place', () => {
  const dir = repo();
  const moved = join(fresh(), 'moved');
  mkdirSync(moved);
  git(moved, ['init', '-q', '--template=', '--separate-git-dir', join(dir, '.git', 'inner')]);
  git(moved, ['config', 'core.worktree', join(dir, 'old')]);
  mkdirSync(join(dir, 'old'));
  put(moved, 'new.txt');
  expect(why(moved)).toBe('no work tree');
});

it('starts no copy in a repository without a work tree, nor in `.git` itself', () => {
  const dir = repo();
  expect(why(join(dir, '.git'))).toBe('no work tree');
  git(dir, ['config', 'core.bare', 'true']);
  expect(why(dir)).toBe('no work tree');
});

// --- each way of failing

it('says that git failed where it had anything to say beside its answer', () => {
  const dir = repo('kept/a.txt');
  put(dir, 'kept/new.txt');
  // Its files can be read by name, and git cannot list them: it says so, and ends well.
  chmodSync(join(dir, 'kept'), 0o300);
  try {
    expect(why(dir)).toBe('git failed');
  } finally {
    chmodSync(join(dir, 'kept'), 0o700);
  }
});

/** The time each call of git was given, where each takes `takes` on the clock that is asked, and how it all ended. */
function given(dir: string, takes: number): { times: number[]; ended: ReturnType<typeof why> } {
  const times: number[] = [];
  const now = performance.now.bind(performance);
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + times.length * takes);
  const real = processes.spawnSync as (...args: unknown[]) => unknown;
  const calls = vi.spyOn(processes, 'spawnSync').mockImplementation(((...args: unknown[]) => {
    times.push((args[2] as { timeout: number }).timeout);
    return real(...args);
  }) as never);
  syncBuiltinESMExports();
  try {
    return { times, ended: why(dir) };
  } finally {
    clock.mockRestore();
    calls.mockRestore();
    syncBuiltinESMExports();
  }
}

it('gives git no more than five seconds for one answer, and ends it then', () => {
  const dir = repo();
  rmSync(join(dir, '.git', 'index'));
  // Git waits for ever to open a pipe that nothing writes into.
  execFileSync('/usr/bin/mkfifo', [join(dir, '.git', 'index')]);
  const { times, ended } = given(dir, 0);
  expect(ended).toBe('git failed');
  expect(times[0]).toBe(5000);
  expect(Math.max(...times)).toBe(5000);
});

it('gives git no more than ten seconds for all its answers', () => {
  const { times, ended } = given(repo(), 4000);
  // The last had no time left, or was done in it and the next look at the disk was too late.
  expect(['git failed', 'look too long']).toContain(ended);
  expect(times.length).toBeGreaterThanOrEqual(4);
  for (const [i, ms] of times.entries()) expect(ms, `call ${i}`).toBeLessThanOrEqual([5000, 5000, 2000, 1, 1][i]!);
  // Never 0, which would be no limit.
  expect(Math.min(...times)).toBe(1);
});

it('says that a folder is no repository', () => {
  expect([why(fresh()), why(join(base, 'none'))]).toEqual(['no repository', 'no repository']);
});

it('says that git failed', () => {
  const dir = repo();
  writeFileSync(join(dir, '.git', 'index'), 'not an index');
  expect(why(dir)).toBe('git failed');
});

it('says that an answer was cut', () => {
  const dir = repo();
  const blob = git(dir, ['rev-parse', 'HEAD:seen.txt']).trim();
  // Entries of the index alone, with no file on the disk: more bytes of an answer than are read.
  const lines = Array.from({ length: Math.ceil(READ_BYTES / 200) }, (_, i) => `100644 ${blob}\t${'n'.repeat(200)}${i}\n`);
  git(dir, ['update-index', '--index-info'], lines.join(''));
  expect(why(dir)).toBe('answer cut');
});

it('takes 2,000 paths and no more', () => {
  const dir = repo();
  // `.git` is one of them.
  put(dir, ...Array.from({ length: 1999 }, (_, i) => `n${i}`));
  // So many are over the size too, under a folder with a name of any length: the number is looked at first.
  expect(why(dir)).toBe('rules too long');
  put(dir, 'one-more');
  expect(why(dir)).toBe('too many paths');
});

it('takes rules of 100 KB together and no more', () => {
  const dir = repo();
  const name = (i: number): string => `${'n'.repeat(200)}${i}`;
  put(dir, ...Array.from({ length: 250 }, (_, i) => name(i)));
  expect(why(dir)).toBe('none');
  expect(Buffer.byteLength(denyRules(refusedPaths(dir)).join(''))).toBeLessThanOrEqual(MAX_RULE_BYTES);
  put(dir, ...Array.from({ length: 250 }, (_, i) => name(250 + i)));
  expect(why(dir)).toBe('rules too long');
});

it.each<[string, (dir: string) => void, 'lstatSync' | 'readdirSync']>([
  ['each entry on record', (dir) => {
    put(dir, ...Array.from({ length: 30 }, (_, i) => `on-${i}`));
    git(dir, ['add', '-A']);
  }, 'lstatSync'],
  ['each folder on record', (dir) => {
    put(dir, ...Array.from({ length: 30 }, (_, i) => `on-${i}/a.txt`));
    git(dir, ['add', '-A']);
  }, 'readdirSync'],
  ['each path that is not', (dir) => put(dir, ...Array.from({ length: 30 }, (_, i) => `new-${i}`)), 'lstatSync'],
])('ends its look at the disk after ten seconds too, at %s', (_name, fill, slow) => {
  const dir = repo();
  fill(dir);
  // Each such look takes a second, on the clock that is asked.
  let looks = 0;
  const now = performance.now.bind(performance);
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + looks * 1000);
  const real = fs[slow] as (...args: unknown[]) => unknown;
  const slowed = vi.spyOn(fs, slow).mockImplementation(((...args: unknown[]) => {
    looks += 1;
    return real(...args);
  }) as never);
  syncBuiltinESMExports();
  try {
    expect(why(dir)).toBe('look too long');
    expect(looks).toBeLessThanOrEqual(11);
  } finally {
    clock.mockRestore();
    slowed.mockRestore();
    syncBuiltinESMExports();
  }
});

it('looks at a repository of 40,000 files with paths of ordinary length', () => {
  const dir = repo();
  const blob = git(dir, ['rev-parse', 'HEAD:seen.txt']).trim();
  // Entries of the index alone, with no file on the disk.
  const names = Array.from({ length: 40_000 }, (_, i) => `packages/some-package-${i % 200}/source/parts/part-${i}`.padEnd(65, 'n'));
  git(dir, ['update-index', '--index-info'], names.map((name) => `100644 ${blob}\t${name}\n`).join(''));
  put(dir, 'new.txt');
  expect(refused(dir)).toEqual(['.git/', 'new.txt']);
});

// --- the program that a repository's settings name

it.each<[string, (script: string) => string]>([
  ['a script', (script) => `fsmonitor = ${script}`],
  ['git\'s own', () => 'fsmonitor = true'],
  ['git\'s own, in the short form', () => 'fsmonitor'],
  ['a script without a name', () => 'fsmonitor ='],
  ['a script after a no', (script) => `fsmonitor = false\n\tfsmonitor = ${script}`],
])('starts no copy where the repository\'s settings have %s watch its files, and does not run it', (_name, setting) => {
  const dir = repo();
  const [script, mark] = [join(fresh(), 'watch'), join(fresh(), 'ran')];
  writeFileSync(script, `#!/bin/sh\n: > '${mark}'\n`, { mode: 0o755 });
  appendFileSync(join(dir, '.git', 'config'), `[core]\n\t${setting(script)}\n`);
  expect([why(dir), existsSync(mark)]).toEqual(['fsmonitor', false]);
});

it.each(['false', 'No', 'off', '0'])('looks at a repository whose settings say %s to that', (value) => {
  const dir = repo();
  git(dir, ['config', 'core.fsmonitor', value]);
  put(dir, 'new.txt');
  expect(refused(dir)).toEqual(['.git/', 'new.txt']);
});

// --- the rule for a path

it.each<[string, string]>([
  ['/made-up/a.txt', 'Read(//made-up/a.txt)'],
  ['/made-up/folder/', 'Read(//made-up/folder/**)'],
  ['/made-up/a b/(1) {x,y} !#?.txt ', 'Read(//made-up/a b/(1) {x,y} !#?.txt )'],
  ['/made-up/a[1]*z', 'Read(//made-up/a\\[1\\]\\*z)'],
  ['/made-up/[x] */', 'Read(//made-up/\\[x\\] \\*/**)'],
  ['/made-up/nl\nx', 'Read(//made-up/nl\nx)'],
])('makes of %j the rule %j', (path, rule) => {
  expect(ruleFor(path)).toBe(rule);
});

it('changes nothing in the repository it looks at', () => {
  const dir = repo();
  refusedPaths(dir);
  expect(existsSync(join(dir, '.git', 'index.lock'))).toBe(false);
  expect(git(dir, ['status', '--porcelain'])).toBe('');
});
