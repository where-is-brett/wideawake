// Every file here is made up and lives under the temporary folder.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { copyArgs } from './copy.ts';
import { keepOutLines, leadSession, liveSetting, readSetting, repositoryFolder, SETTING_MAX } from './setting.ts';
import type { Setting } from './setting.ts';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'live-setting-')));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const text = (t: string): Setting => ({ t: 'text', text: t });
const SESSION = ['0f8e2a11', '4c3b', '4d92', '9a7e', '1b2c3d4e5f60'].join('-');

describe('one reading', () => {
  const file = (name: string): string => join(base, name);

  it('gives a plain file whole, and says of a missing one that it is missing', () => {
    writeFileSync(file('plain'), 'on\n');
    expect(readSetting(file('plain'))).toEqual(text('on\n'));
    expect(readSetting(file('none'))).toEqual({ t: 'missing' });
  });

  it('follows no link and takes no folder, pipe or file over the size', () => {
    writeFileSync(file('target'), 'on\n');
    symlinkSync(file('target'), file('link'));
    symlinkSync(file('nowhere'), file('loose'));
    mkdirSync(file('folder'));
    spawnSync('/usr/bin/mkfifo', [file('pipe')]);
    writeFileSync(file('long'), 'x'.repeat(SETTING_MAX + 1));
    for (const name of ['link', 'loose', 'folder', 'pipe', 'long']) expect([name, readSetting(file(name))]).toEqual([name, { t: 'unreadable' }]);
  });
});

describe('live', () => {
  const on = (models: string[] = [], efforts: string[] = [], coldStarts = 20) => ({ on: true, live: { models, efforts, coldStarts } });

  it.each<[string, ReturnType<typeof on>]>([
    ['on', on()],
    ['on\n', on()],
    ['\non\n\n', on()],
    ['on\nmodels m-1 m-2\nefforts low high\ncold-starts 5\n', on(['m-1', 'm-2'], ['low', 'high'], 5)],
    ['cold-starts 0\non\n', on([], [], 0)],
    ['on\ncold-starts 20\n', on()],
  ])('%j is on', (t, wanted) => expect(liveSetting(text(t))).toEqual(wanted));

  it.each(['', '\n\n', 'off', 'off\n'])('%j is off without a word', (t) => expect(liveSetting(text(t))).toEqual({ on: false, fault: null }));

  it.each<[string, string]>([
    ['models m-1\n', 'not on'],
    ['off\non\n', 'line'],
    ['On\n', 'line'],
    ['on \n', 'line'],
    ['on\r\n', 'line'],
    ['on\ncolour green\n', 'line'],
    ['on\nmodels\n', 'line'],
    ['on\nmodels  m-1\n', 'name'],
    ['on\nmodels -x\n', 'name'],
    ['on\nefforts low,high\n', 'name'],
    [`on\nmodels ${'m'.repeat(65)}\n`, 'name'],
    ['on\non\n', 'twice'],
    ['on\nmodels m-1\nmodels m-2\n', 'twice'],
    ['on\ncold-starts 5\ncold-starts 5\n', 'twice'],
    ['on\ncold-starts 21\n', 'number'],
    ['on\ncold-starts -1\n', 'number'],
    ['on\ncold-starts five\n', 'number'],
    ['on\ncold-starts 5.0\n', 'number'],
    ['on\ncold-starts 007\n', 'number'],
    ['on\ncold-starts 5 6\n', 'number'],
  ])('%j is off: %s', (t, fault) => expect(liveSetting(text(t))).toEqual({ on: false, fault }));

  it('is off without a word where the file is missing, and with one where it cannot be read', () => {
    expect(liveSetting({ t: 'missing' })).toEqual({ on: false, fault: null });
    expect(liveSetting({ t: 'unreadable' })).toEqual({ on: false, fault: 'unreadable' });
  });
});

describe('conversation and keep-out', () => {
  it('takes a session and a folder, and a model at will', () => {
    expect(leadSession(text(`session ${SESSION}\nfolder /made up/here\n`))).toEqual({ session: SESSION, folder: '/made up/here', model: null });
    expect(leadSession(text(`model m-1\nfolder /a\nsession ${SESSION}`))).toEqual({ session: SESSION, folder: '/a', model: 'm-1' });
  });

  it.each([
    '',
    `session ${SESSION}\n`,
    'folder /a\n',
    'session not-one\nfolder /a\n',
    `session ${SESSION.toUpperCase()}\nfolder /a\n`,
    `session ${SESSION}\nfolder a/b\n`,
    `session ${SESSION}\nfolder /a\nmodel -x\n`,
    `session ${SESSION}\nfolder /a\nfolder /b\n`,
    `session ${SESSION}\nfolder /a\nname lead\n`,
    `session ${SESSION} \nfolder /a\n`,
  ])('%j names no lead', (t) => expect(leadSession(text(t))).toBeNull());

  it('names no lead where there is no file to read', () => {
    expect([leadSession({ t: 'missing' }), leadSession({ t: 'unreadable' })]).toEqual([null, null]);
  });

  it('keeps out the lines as they are, and nothing of a file that cannot be read', () => {
    expect(keepOutLines(text('the pricing talk\n  two words  \n'))).toEqual(['the pricing talk', '  two words  ', '']);
    expect([keepOutLines({ t: 'missing' }), keepOutLines({ t: 'unreadable' })]).toEqual([[], []]);
  });
});

describe('the folder a lead may be at work in', () => {
  const env = { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (cwd: string, ...args: string[]): void => {
    const r = spawnSync('/usr/bin/git', args, { cwd, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
  };
  const repository = (name: string): string => {
    const repo = join(base, name);
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main', '--template=');
    git(repo, 'config', 'user.name', 't');
    git(repo, 'config', 'user.email', 't@example.invalid');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'made up');
    return repo;
  };
  const link = (to: string): string => {
    const at = `${to}-link`;
    symlinkSync(to, at);
    return at;
  };
  let repo = '';
  let tree = '';
  let other = '';
  let inside = '';
  let home = '';
  let forged = '';
  let named = '';
  beforeAll(() => {
    repo = repository('repo');
    other = repository('other');
    tree = join(base, 'tree');
    git(repo, 'worktree', 'add', '-q', '-b', 'piece', tree);
    inside = join(repo, 'inside');
    home = join(base, 'home');
    forged = join(base, 'forged');
    for (const dir of [inside, home, forged]) mkdirSync(dir);
    // A folder that says of itself that it is the repository's worktree, which the repository does not say.
    writeFileSync(join(forged, '.git'), `gitdir: ${join(repo, '.git/worktrees/tree')}\n`);
    // One whose made-up entry, outside the repository, names it back.
    named = join(base, 'named');
    const entry = join(base, 'entry');
    for (const dir of [named, entry]) mkdirSync(dir);
    writeFileSync(join(named, '.git'), `gitdir: ${entry}\n`);
    writeFileSync(join(entry, 'gitdir'), `${join(named, '.git')}\n`);
  });

  it('is the repository or a worktree of it, also through a link, and is given by its real path', () => {
    expect(repositoryFolder(repo, repo)).toBe(repo);
    expect(repositoryFolder(tree, repo)).toBe(tree);
    expect(repositoryFolder(link(repo), repo)).toBe(repo);
    expect(repositoryFolder(link(tree), repo)).toBe(tree);
    expect(repositoryFolder(tree, `${repo}-link`)).toBe(tree);
  });

  it('is no other folder, also through a link', () => {
    for (const folder of [inside, other, home, forged, named]) {
      expect([folder, repositoryFolder(folder, repo)]).toEqual([folder, null]);
      expect(repositoryFolder(link(folder), repo)).toBeNull();
    }
    expect(repositoryFolder(join(base, 'gone'), repo)).toBeNull();
    expect(repositoryFolder(repo, join(base, 'gone'))).toBeNull();
  });
});

// Nothing in the spool loosens anything.
it('leaves every argument and limit of a copy the same, whatever 5,000 texts in live and conversation say', () => {
  const PIECES = ['on', 'off', 'models', 'efforts', 'cold-starts', 'session', 'folder', 'model', SESSION, '/a', ' ', ' ', '\n', '\n', '\n', '-', '--tools', 'Bash', '20', '999', 'm-1', '=', '"', '\r', String.fromCharCode(0), 'é'];
  let seed = 7;
  const next = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
  const random = (): string => Array.from({ length: next(14) }, () => PIECES[next(PIECES.length)]).join('');
  const plain = copyArgs(SESSION, { model: null, effort: null }, []);
  /** The arguments without the three the spool may name. */
  const others = (args: string[]): string[] => args.filter((a, i) => !['--resume', '--model', '--effort'].includes(a) && !['--resume', '--model', '--effort'].includes(args[i - 1]!));
  let ons = 0;
  let leads = 0;
  for (let i = 0; i < 5000; i++) {
    const head = next(2) === 0 ? 'on\n' : '';
    const live = liveSetting(text(head + random()));
    const lead = leadSession(text((next(2) === 0 ? `session ${SESSION}\nfolder /a\n` : '') + random()));
    if (live.on) {
      ons++;
      expect(Object.keys(live.live).sort()).toEqual(['coldStarts', 'efforts', 'models']);
      expect(live.live.coldStarts).toBeLessThanOrEqual(20);
      for (const name of [...live.live.models, ...live.live.efforts]) expect(name).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,63}$/);
    }
    if (lead !== null) leads++;
    const choice = { model: (live.on && live.live.models[0]) || null, effort: (live.on && live.live.efforts[0]) || null };
    expect(others(copyArgs(lead?.session ?? SESSION, choice, []))).toEqual(others(plain));
  }
  expect([ons > 100, leads > 100]).toEqual([true, true]);
});
