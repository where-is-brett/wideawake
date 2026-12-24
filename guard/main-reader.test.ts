import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isSecond, looseRef, readMain, secondNames } from './main-reader.ts';
import type { Pins } from './pins.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';

const GIT_ENV = {
  PATH: '/usr/bin:/bin',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
};
const REF = 'refs/heads/main';
const git = (cwd: string, ...args: string[]) => execFileSync('/usr/bin/git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();

let repo: string;
let a: string;
let b: string;

beforeEach(() => {
  repo = join(realpathSync(makeTmp('main')), 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'gc.auto', '0');
  git(repo, 'config', 'maintenance.auto', 'false');
  writeFileSync(join(repo, 'f'), '1');
  git(repo, 'add', 'f');
  git(repo, 'commit', '-q', '-m', 'one');
  a = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(repo, 'f'), '2');
  git(repo, 'commit', '-q', '-a', '-m', 'two');
  b = git(repo, 'rev-parse', 'HEAD');
});
afterEach(() => cleanTmp());

function pins(): Pins {
  const r = statSync(repo);
  const g = statSync(join(repo, '.git'));
  let section = '';
  const cfg: string[] = [];
  for (const l of readFileSync(join(repo, '.git', 'config'), 'utf8').split('\n').map((x) => x.trim())) {
    const h = /^\[(\w+)\]$/.exec(l);
    if (h !== null) section = h[1]!.toLowerCase();
    else if (l !== '') cfg.push(`${section}\t${l}`);
  }
  return { repo, repoDev: r.dev, repoIno: r.ino, gitDev: g.dev, gitIno: g.ino, configBaseline: cfg } as unknown as Pins;
}
const gitPath = (...p: string[]) => join(repo, '.git', ...p);

describe('readMain', () => {
  it('reads a loose ref only', () => {
    expect(readMain(pins())).toEqual({ seen: b, signs: [] });
  });
  it('reads a packed ref only', () => {
    git(repo, 'pack-refs', '--all');
    rmSync(gitPath('refs', 'heads', 'main'), { force: true });
    expect(readMain(pins())).toEqual({ seen: b, signs: [] });
  });
  it('lets the loose ref win over the packed one', () => {
    git(repo, 'pack-refs', '--all');
    writeFileSync(gitPath('refs', 'heads', 'main'), `${a}\n`);
    expect(readMain(pins())).toEqual({ seen: a, signs: [] });
  });
  it('flags a symbolic ref', () => {
    writeFileSync(gitPath('refs', 'heads', 'main'), 'ref: refs/heads/x\n');
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['symbolic-ref'] });
  });
  it('flags a bad ref', () => {
    writeFileSync(gitPath('refs', 'heads', 'main'), `${b.toUpperCase()}\n`);
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['bad-ref'] });
    writeFileSync(gitPath('refs', 'heads', 'main'), b);
    expect(readMain(pins()).signs).toEqual(['bad-ref']);
  });
  it('flags a duplicate in packed-refs, even beside a loose ref', () => {
    git(repo, 'pack-refs', '--all');
    appendFileSync(gitPath('packed-refs'), `${a} refs/heads/main\n`);
    writeFileSync(gitPath('refs', 'heads', 'main'), `${b}\n`);
    const r = readMain(pins());
    expect(r.signs).toEqual(['packed-duplicate']);
    expect(r.seen).toBe('unreadable');
  });
  it('skips header and peeled lines', () => {
    git(repo, 'tag', '-a', '-m', 't', 'v1');
    git(repo, 'pack-refs', '--all');
    rmSync(gitPath('refs', 'heads', 'main'), { force: true });
    expect(readFileSync(gitPath('packed-refs'), 'utf8')).toMatch(/^\^/m);
    expect(readMain(pins())).toEqual({ seen: b, signs: [] });
  });
  it('is unreadable with neither a loose nor a packed ref', () => {
    rmSync(gitPath('refs', 'heads', 'main'));
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['unreadable'] });
  });
  it('flags a config line outside the baseline', () => {
    const p = pins();
    appendFileSync(gitPath('config'), '[extensions]\n\trefStorage = reftable\n');
    expect(readMain(p)).toEqual({ seen: b, signs: ['config'] });
  });
  it('flags a core line outside the baseline, in any letter case, with a subsection', () => {
    const p = pins();
    appendFileSync(gitPath('config'), '[CORE "x"]\n\tfsmonitor = evil\n');
    expect(readMain(p).signs).toEqual(['config']);
  });
  it('flags a core line on the header line', () => {
    const p = pins();
    appendFileSync(gitPath('config'), '[core] worktree = /elsewhere\n');
    expect(readMain(p).signs).toEqual(['config']);
  });
  it('flags an include section, and an includeIf section', () => {
    const p = pins();
    appendFileSync(gitPath('config'), '[include]\n\tpath = /elsewhere\n');
    expect(readMain(p).signs).toEqual(['config']);
    writeFileSync(gitPath('config'), '[core]\n\tbare = false\n[includeIf "gitdir:/x"]\n\tpath = y\n');
    expect(readMain({ ...p, configBaseline: ['core\tbare = false'] }).signs).toEqual(['config']);
  });
  it('ignores comments, blanks and other sections', () => {
    const p = pins();
    appendFileSync(gitPath('config'), '\n# note\n; note\n[user]\n\tname = x\n');
    expect(readMain(p).signs).toEqual([]);
  });
  it('flags a replace ref', () => {
    git(repo, 'replace', a, b);
    expect(readMain(pins()).signs).toEqual(['replace']);
  });
  it('flags a replace ref in packed-refs', () => {
    git(repo, 'replace', a, b);
    git(repo, 'pack-refs', '--all');
    expect(readMain(pins()).signs).toEqual(['replace']);
  });
  it('flags info/grafts', () => {
    mkdirSync(gitPath('info'), { recursive: true });
    writeFileSync(gitPath('info', 'grafts'), '');
    expect(readMain(pins()).signs).toEqual(['grafts']);
  });
  it('flags objects/info/alternates', () => {
    mkdirSync(gitPath('objects', 'info'), { recursive: true });
    writeFileSync(gitPath('objects', 'info', 'alternates'), '');
    expect(readMain(pins()).signs).toEqual(['alternates']);
  });
  it('flags a reftable folder, and a symlink in its place', () => {
    mkdirSync(gitPath('reftable'));
    expect(readMain(pins()).signs).toEqual(['reftable']);
    rmSync(gitPath('reftable'), { recursive: true });
    symlinkSync('/nonexistent', gitPath('reftable'));
    expect(readMain(pins()).signs).toEqual(['reftable']);
  });
  it('returns sorted signs without duplicates', () => {
    const p = pins();
    mkdirSync(gitPath('reftable'));
    mkdirSync(gitPath('info'), { recursive: true });
    writeFileSync(gitPath('info', 'grafts'), '');
    appendFileSync(gitPath('config'), '[extensions]\n\tx = y\n[extensions]\n\tz = y\n');
    expect(readMain(p).signs).toEqual(['config', 'grafts', 'reftable']);
  });
  it('flags .git renamed and recreated', () => {
    const p = pins();
    renameSync(gitPath(), join(repo, '.git-old'));
    mkdirSync(gitPath());
    expect(readMain(p)).toEqual({ seen: 'unreadable', signs: ['repo-moved'] });
  });
  it('flags a repo folder swapped for another', () => {
    const p = pins();
    renameSync(repo, `${repo}-old`);
    mkdirSync(repo);
    expect(readMain(p)).toEqual({ seen: 'unreadable', signs: ['repo-moved'] });
  });
  it('is unreadable when refs/heads/main is a symlink', () => {
    rmSync(gitPath('refs', 'heads', 'main'));
    writeFileSync(join(repo, 'target'), `${b}\n`);
    symlinkSync(join(repo, 'target'), gitPath('refs', 'heads', 'main'));
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['unreadable'] });
  });

  const gitCfg = (...args: string[]) => git(repo, 'config', '--file', gitPath('config'), ...args);
  it('flags a second section header on the same line, and git really reads it', () => {
    const p = pins();
    appendFileSync(gitPath('config'), '[user][core]worktree=/x\n');
    expect(gitCfg('--get', 'core.worktree')).toBe('/x');
    expect(readMain(p).signs).toEqual(['config']);
  });
  it('flags an include after another header on the same line, and git really reads it', () => {
    const p = pins();
    const outside = join(realpathSync(makeTmp('inc')), 'f');
    writeFileSync(outside, '[core]\n\tfsmonitor = evil\n');
    appendFileSync(gitPath('config'), `[user][include]path=${outside}\n`);
    expect(git(repo, 'config', '--includes', '--file', gitPath('config'), '--get', 'core.fsmonitor')).toBe('evil');
    expect(readMain(p).signs).toEqual(['config']);
  });
  it('flags a lone CR, and git really reads it as a line break', () => {
    const p = pins();
    appendFileSync(gitPath('config'), '[user]\r[core]worktree=/x\n');
    expect(gitCfg('--get', 'core.worktree')).toBe('/x');
    expect(readMain(p).signs).toEqual(['config']);
  });
  it('allows a comment after a header', () => {
    const p = pins();
    appendFileSync(gitPath('config'), '[user] # mine\n\tname = x\n');
    expect(readMain(p).signs).toEqual([]);
  });
  it('flags .git/shallow', () => {
    writeFileSync(gitPath('shallow'), `${a}\n`);
    expect(readMain(pins()).signs).toEqual(['shallow']);
  });
  it('flags .git/commondir, and git really reads the other repository', () => {
    const other = join(realpathSync(makeTmp('other')), 'repo');
    mkdirSync(other);
    git(other, 'init', '-q', '-b', 'main');
    git(other, 'config', 'gc.auto', '0');
    git(other, 'config', 'maintenance.auto', 'false');
    writeFileSync(join(other, 'g'), 'x');
    git(other, 'add', 'g');
    git(other, 'commit', '-q', '-m', 'other');
    const otherHash = git(other, 'rev-parse', 'HEAD');
    writeFileSync(gitPath('commondir'), `${join(other, '.git')}\n`);
    expect(git(repo, 'rev-parse', 'refs/heads/main')).toBe(otherHash);
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['commondir'] });
  });
  it('is unreadable for a ref over 4 KiB', () => {
    writeFileSync(gitPath('refs', 'heads', 'main'), 'a'.repeat(4097));
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['unreadable'] });
  });
  it('is unreadable for a packed-refs file over 16 MiB', () => {
    rmSync(gitPath('refs', 'heads', 'main'));
    writeFileSync(gitPath('packed-refs'), '');
    truncateSync(gitPath('packed-refs'), 16 * 1024 * 1024 + 1);
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['unreadable'] });
  });
  it('is unreadable for a malformed packed-refs line', () => {
    writeFileSync(gitPath('packed-refs'), `${a}refs/heads/x\n`);
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['unreadable'] });
  });
  it('is unreadable when packed-refs does not end in a newline', () => {
    writeFileSync(gitPath('packed-refs'), `${a} refs/heads/x`);
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['unreadable'] });
  });
  it('is unreadable when packed-refs says sorted but is not', () => {
    writeFileSync(gitPath('packed-refs'), `# pack-refs with: peeled fully-peeled sorted \n${a} refs/heads/z\n${a} refs/heads/a\n`);
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['unreadable'] });
    writeFileSync(gitPath('packed-refs'), `# pack-refs with: peeled fully-peeled \n${a} refs/heads/z\n${a} refs/heads/a\n`);
    expect(readMain(pins()).signs).toEqual([]);
  });
  it('is unreadable when refs/heads/main is a folder', () => {
    rmSync(gitPath('refs', 'heads', 'main'));
    mkdirSync(gitPath('refs', 'heads', 'main'));
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['unreadable'] });
  });
  it('is unreadable, not moved, when the repo folder is gone', () => {
    const p = pins();
    rmSync(repo, { recursive: true });
    expect(readMain(p)).toEqual({ seen: 'unreadable', signs: ['unreadable'] });
  });

  describe('a broken git folder falls through to the parent repository', () => {
    let child: string;
    let parentGit: string;
    beforeEach(() => {
      const parent = join(realpathSync(makeTmp('parent')), 'parent');
      mkdirSync(parent);
      git(parent, 'init', '-q', '-b', 'main');
      git(parent, 'config', 'gc.auto', '0');
      git(parent, 'config', 'maintenance.auto', 'false');
      writeFileSync(join(parent, 'p'), 'p');
      git(parent, 'add', 'p');
      git(parent, 'commit', '-q', '-m', 'parent');
      parentGit = join(parent, '.git');
      child = join(parent, 'child');
      mkdirSync(child);
      git(child, 'init', '-q', '-b', 'main');
      git(child, 'config', 'gc.auto', '0');
      git(child, 'config', 'maintenance.auto', 'false');
      writeFileSync(join(child, 'c'), 'c');
      git(child, 'add', 'c');
      git(child, 'commit', '-q', '-m', 'child');
      repo = child;
    });
    const childPins = () => pins();
    it('with HEAD missing', () => {
      const p = childPins();
      rmSync(join(child, '.git', 'HEAD'));
      expect(realpathSync(resolve(child, git(child, 'rev-parse', '--git-dir')))).toBe(parentGit);
      expect(readMain(p)).toEqual({ seen: 'unreadable', signs: ['not-a-repo'] });
    });
    it('with HEAD garbage', () => {
      const p = childPins();
      writeFileSync(join(child, '.git', 'HEAD'), 'garbage\n');
      expect(realpathSync(resolve(child, git(child, 'rev-parse', '--git-dir')))).toBe(parentGit);
      expect(readMain(p)).toEqual({ seen: 'unreadable', signs: ['not-a-repo'] });
    });
    it('with refs missing', () => {
      const p = childPins();
      rmSync(join(child, '.git', 'refs'), { recursive: true });
      expect(realpathSync(resolve(child, git(child, 'rev-parse', '--git-dir')))).toBe(parentGit);
      expect(readMain(p)).toEqual({ seen: 'unreadable', signs: ['not-a-repo'] });
    });
    it('with objects missing', () => {
      const p = childPins();
      rmSync(join(child, '.git', 'objects'), { recursive: true });
      expect(realpathSync(resolve(child, git(child, 'rev-parse', '--git-dir')))).toBe(parentGit);
      expect(readMain(p)).toEqual({ seen: 'unreadable', signs: ['not-a-repo'] });
    });
    it('with refs a symlink', () => {
      const p = childPins();
      renameSync(join(child, '.git', 'refs'), join(child, 'refs-moved'));
      symlinkSync(join(child, 'refs-moved'), join(child, '.git', 'refs'));
      expect(readMain(p).signs).toEqual(['not-a-repo']);
    });
    const viaMode = (rel: string[], mode: number) => {
      const p = childPins();
      const target = join(child, '.git', ...rel);
      chmodSync(target, mode);
      try {
        expect(readMain(p)).toEqual({ seen: 'unreadable', signs: ['not-a-repo'] });
        expect(realpathSync(resolve(child, git(child, 'rev-parse', '--git-dir')))).toBe(parentGit);
      } finally {
        chmodSync(target, rel.length === 1 && rel[0] === 'HEAD' ? 0o644 : 0o755);
      }
    };
    it('with objects at mode 600', () => viaMode(['objects'], 0o600));
    it('with refs at mode 600', () => viaMode(['refs'], 0o600));
    it('with HEAD at mode 000', () => viaMode(['HEAD'], 0o000));
    it('with .git at mode 600, a sign is raised and seen is unreadable', () => {
      const p = childPins();
      chmodSync(join(child, '.git'), 0o600);
      try {
        const r = readMain(p);
        expect(r.seen).toBe('unreadable');
        expect(r.signs.length).toBeGreaterThan(0);
        expect(realpathSync(resolve(child, git(child, 'rev-parse', '--git-dir')))).toBe(parentGit);
      } finally {
        chmodSync(join(child, '.git'), 0o755);
      }
    });
    it('with .git gone, as repo-moved', () => {
      const p = childPins();
      rmSync(join(child, '.git'), { recursive: true });
      expect(realpathSync(resolve(child, git(child, 'rev-parse', '--git-dir')))).toBe(parentGit);
      expect(readMain(p)).toEqual({ seen: 'unreadable', signs: ['repo-moved'] });
    });
    it('is quiet for a sound child', () => {
      expect(readMain(childPins()).signs).toEqual([]);
    });
  });
  it('accepts a detached HEAD', () => {
    writeFileSync(gitPath('HEAD'), `${b}\n`);
    expect(readMain(pins())).toEqual({ seen: b, signs: [] });
  });
  it('flags .git replaced by a gitfile as repo-moved', () => {
    const p = pins();
    renameSync(gitPath(), join(repo, 'git-elsewhere'));
    writeFileSync(gitPath(), `gitdir: ${join(repo, 'git-elsewhere')}\n`);
    expect(readMain(p)).toEqual({ seen: 'unreadable', signs: ['repo-moved'] });
  });
  it('flags .git replaced by a symlink as repo-moved', () => {
    const p = pins();
    renameSync(gitPath(), join(repo, 'git-elsewhere'));
    symlinkSync(join(repo, 'git-elsewhere'), gitPath());
    expect(readMain(p)).toEqual({ seen: 'unreadable', signs: ['repo-moved'] });
  });
  it('is unreadable when packed-refs holds a CR', () => {
    writeFileSync(gitPath('packed-refs'), `${a} refs/heads/x\r\n`);
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['unreadable'] });
  });
  it('is unreadable for a config over 1 MiB', () => {
    const p = pins();
    writeFileSync(gitPath('config'), '');
    truncateSync(gitPath('config'), 1024 * 1024 + 1);
    expect(readMain(p)).toEqual({ seen: 'unreadable', signs: ['unreadable'] });
  });
});

// Where the disk heeds case, a loose Main beside main is not seen: git does not mix the two up there.
describe('a second name of main', () => {
  const head = (...p: string[]) => gitPath('refs', 'heads', ...p);
  const MAIN = 'refs/heads/main';
  const OTHER = 'refs/heads/Main';
  /** packed-refs written by hand, with no header, and no loose main left. */
  const packedOnly = (...lines: [string, string][]) => {
    rmSync(head('main'), { force: true });
    writeFileSync(gitPath('packed-refs'), lines.map(([sha, ref]) => `${sha} ${ref}\n`).join(''));
  };
  const sign = (seen: string, second: string[] = [OTHER]) => ({ seen, signs: ['second-main'], second });

  it('sees a loose Main beside a packed main at another commit', () => {
    packedOnly([b, MAIN]);
    writeFileSync(head('Main'), `${a}\n`);
    expect(readMain(pins())).toEqual(sign(b));
  });
  it('does not take Main alone for main', () => {
    rmSync(head('main'));
    writeFileSync(head('Main'), `${b}\n`);
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['second-main', 'unreadable'], second: [OTHER] });
  });
  it('sees a packed Main beside a loose main', () => {
    writeFileSync(gitPath('packed-refs'), `${a} ${OTHER}\n`);
    expect(readMain(pins())).toEqual(sign(b));
  });
  it('sees a packed Main beside a packed main', () => {
    packedOnly([a, OTHER], [b, MAIN]);
    expect(readMain(pins())).toEqual(sign(b));
  });
  it('lists MAIN and Main sorted, each once', () => {
    packedOnly([a, OTHER], [a, 'refs/heads/MAIN'], [b, MAIN]);
    writeFileSync(head('Main'), `${a}\n`);
    expect(readMain(pins())).toEqual(sign(b, ['refs/heads/MAIN', OTHER]));
  });
  it('sees a folder Main beside a packed main', () => {
    packedOnly([b, MAIN]);
    mkdirSync(head('Main'));
    writeFileSync(head('Main', 'x'), `${a}\n`);
    expect(readMain(pins())).toEqual(sign(b));
  });
  it('a link named Main is unreadable, as before', () => {
    packedOnly([b, MAIN]);
    writeFileSync(join(repo, 'target'), `${a}\n`);
    symlinkSync(join(repo, 'target'), head('Main'));
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['unreadable'] });
  });
  it('gives no sign for names that only begin like main', () => {
    for (const n of ['mainline', 'main2', 'Mainz']) writeFileSync(head(n), `${a}\n`);
    writeFileSync(gitPath('packed-refs'), `${a} refs/heads/main/x\n`);
    const r = readMain(pins());
    expect(r).toEqual({ seen: b, signs: [] });
    expect('second' in r).toBe(false);
  });
  it('has no second key in an ordinary reading', () => {
    const r = readMain(pins());
    expect(r).toEqual({ seen: b, signs: [] });
    expect('second' in r).toBe(false);
  });
  it('still reads main when refs/heads is a link to a folder', () => {
    renameSync(head(), join(repo, 'heads-moved'));
    symlinkSync(join(repo, 'heads-moved'), head());
    expect(readMain(pins())).toEqual({ seen: b, signs: [] });
  });
  it('takes a missing refs/heads as holding no names', () => {
    rmSync(head(), { recursive: true });
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['unreadable'] });
    writeFileSync(gitPath('packed-refs'), `${b} ${MAIN}\n`);
    expect(readMain(pins())).toEqual({ seen: b, signs: [] });
  });
  it('takes refs/heads under another spelling for a second name', () => {
    renameSync(head(), gitPath('refs', 'Heads'));
    expect(readMain(pins())).toEqual({ seen: 'unreadable', signs: ['second-main', 'unreadable'], second: ['refs/Heads/main'] });
  });
  it.each([
    ['a symbolic ref', 'ref: refs/heads/x\n'],
    ['junk', 'junk\n'],
  ])('does not read a loose Main that holds %s', (_name, text) => {
    packedOnly([b, MAIN]);
    writeFileSync(head('Main'), text);
    expect(readMain(pins())).toEqual(sign(b));
  });
  it('takes from the real path only a spelling of main', () => {
    const at = (real: string, linked = false) => looseRef(() => real, linked);
    expect(at('/r/.git/refs/heads/main')).toBe('main');
    expect(at('/r/.git/refs/heads/Main')).toBe(OTHER);
    expect(at('/r/.git/refs/Heads/main')).toBe('refs/Heads/main');
    // the target of a linked refs/heads has its own names: only the last one says anything
    expect(at('/elsewhere/main', true)).toBe('main');
    expect(at('/elsewhere/Main', true)).toBe(OTHER);
    for (const linked of [false, true]) expect(() => at('/r/.git/refs/heads/x\nforged log line', linked)).toThrow();
    expect(() => at('/elsewhere/main')).toThrow();
  });
  it('takes a main that is gone before its path is asked as no loose name', () => {
    const failing = (code: string) => () => {
      throw Object.assign(new Error(code), { code });
    };
    expect(looseRef(failing('ENOENT'), false)).toBeNull();
    expect(() => looseRef(failing('EACCES'), false)).toThrow('EACCES');
  });
  it('names three second names at most', () => {
    const names = ['MAIN', 'MAin', 'MaIN', 'Main'].map((n) => `refs/heads/${n}`);
    expect(secondNames(names.slice(0, 3))).toContain(': refs/heads/MAIN, refs/heads/MAin, refs/heads/MaIN; landings');
    expect(secondNames(names)).toContain(': refs/heads/MAIN, refs/heads/MAin, refs/heads/MaIN and 1 more; landings');
  });
  // The installed guard may search these folders and not list them.
  it('sees main and Main also when refs/heads may only be searched', () => {
    const searchOnly = () => {
      const p = pins();
      chmodSync(head(), 0o100);
      chmodSync(gitPath('refs'), 0o100);
      try {
        return readMain(p);
      } finally {
        chmodSync(gitPath('refs'), 0o755);
        chmodSync(head(), 0o755);
      }
    };
    expect(searchOnly()).toEqual({ seen: b, signs: [] });
    packedOnly([b, MAIN]);
    writeFileSync(head('Main'), `${a}\n`);
    expect(searchOnly()).toEqual(sign(b));
  });
});

it('a second name is main in plain letters only, so what is printed of one can hide nothing', () => {
  const found = new Set<string>();
  for (let i = 0; i < REF.length; i++) {
    for (let c = 0; c <= 0x10ffff; c++) {
      if (c >= 0xd800 && c <= 0xdfff) continue;
      const letter = String.fromCodePoint(c);
      if (isSecond(REF.slice(0, i) + letter + REF.slice(i + 1))) found.add(letter);
    }
  }
  expect([...found].sort().join('')).toBe('ADEFHIMNRS');
  expect(isSecond(`${REF}\u200b`)).toBe(false);
});
