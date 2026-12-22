import { execFileSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GuardCwdLost, WalkMoved, readPlain, takeFile, walkDir } from './safe-path.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';

let root: string;
beforeEach(() => {
  root = realpathSync(makeTmp('safe'));
});
const startCwd = process.cwd();
afterEach(() => {
  process.chdir(startCwd);
  cleanTmp();
});

const id = (p: string) => {
  const s = statSync(p);
  return { dev: s.dev, ino: s.ino };
};

describe('walkDir', () => {
  it('opens a plain folder and checks dev and ino', () => {
    mkdirSync(join(root, 'a'));
    closeSync(walkDir(join(root, 'a')));
    closeSync(walkDir(join(root, 'a'), id(join(root, 'a'))));
  });
  it('refuses a symlink in the middle of the path', () => {
    mkdirSync(join(root, 'real'));
    mkdirSync(join(root, 'real', 'inner'));
    symlinkSync(join(root, 'real'), join(root, 'link'));
    expect(() => walkDir(join(root, 'link', 'inner'))).toThrow(/symlink in path/);
  });
  it('refuses a symlink at the end', () => {
    mkdirSync(join(root, 'real'));
    symlinkSync(join(root, 'real'), join(root, 'link'));
    expect(() => walkDir(join(root, 'link'))).toThrow(/symlink in path/);
  });
  it('refuses a dev or ino mismatch', () => {
    mkdirSync(join(root, 'a'));
    const { dev, ino } = id(join(root, 'a'));
    expect(() => walkDir(join(root, 'a'), { dev, ino: ino + 1 })).toThrow(WalkMoved);
    expect(() => walkDir(join(root, 'a'), { dev, ino: ino + 1 })).toThrow(/not the one expected/);
    expect(() => walkDir(join(root, 'a'), { dev: dev + 1, ino })).toThrow(/not the one expected/);
  });
  it('refuses a relative path, a dot part and a file', () => {
    mkdirSync(join(root, 'a'));
    writeFileSync(join(root, 'f'), 'x');
    expect(() => walkDir('a/b')).toThrow(/absolute/);
    expect(() => walkDir(`${root}/a/../a`)).toThrow(/must be plain/);
    expect(() => walkDir(`${root}/./a`)).toThrow(/must be plain/);
    expect(() => walkDir(join(root, 'f'))).toThrow(/not a folder/);
  });
});

describe('readPlain', () => {
  it('reads a plain file within its cap', () => {
    writeFileSync(join(root, 'f'), 'hello');
    expect(readPlain(join(root, 'f'), 5).toString()).toBe('hello');
  });
  it('refuses a symlink', () => {
    writeFileSync(join(root, 'f'), 'hello');
    symlinkSync(join(root, 'f'), join(root, 'l'));
    expect(() => readPlain(join(root, 'l'), 100)).toThrow(/a symlink/);
  });
  it('refuses a FIFO without blocking', () => {
    execFileSync('/usr/bin/mkfifo', [join(root, 'fifo')]);
    expect(() => readPlain(join(root, 'fifo'), 100)).toThrow(/not a plain file/);
  });
  it('refuses a hard link', () => {
    writeFileSync(join(root, 'f'), 'hello');
    linkSync(join(root, 'f'), join(root, 'g'));
    expect(() => readPlain(join(root, 'f'), 100)).toThrow(/more than one link/);
  });
  it('refuses a file over its cap', () => {
    writeFileSync(join(root, 'f'), 'hello');
    expect(() => readPlain(join(root, 'f'), 4)).toThrow(/over the cap/);
  });
  it('refuses a file that grows past its cap after the size check', () => {
    writeFileSync(join(root, 'f'), 'hello');
    expect(() => readPlain(join(root, 'f'), 8, { afterOpen: () => appendFileSync(join(root, 'f'), 'abcdef') })).toThrow(/over the cap/);
  });
  it('refuses a folder', () => {
    mkdirSync(join(root, 'd'));
    expect(() => readPlain(join(root, 'd'), 100)).toThrow(/not a plain file|EISDIR/);
  });
});

describe('takeFile', () => {
  let inbox: string;
  let into: string;
  const CAP = 1024;
  beforeEach(() => {
    inbox = join(root, 'inbox');
    into = join(root, 'work');
    mkdirSync(inbox);
    mkdirSync(into);
  });

  it('copies under a fresh name, then removes the original, and leaves the working folder as it was', () => {
    writeFileSync(join(inbox, 'req.json'), 'payload');
    const here = process.cwd();
    const got = takeFile(inbox, id(inbox), 'req.json', into, CAP);
    expect(got.ok).toBe(true);
    if (!got.ok) return;
    expect(got.path.startsWith(into)).toBe(true);
    expect(readFileSync(got.path, 'utf8')).toBe('payload');
    expect(statSync(got.path).mode & 0o777).toBe(0o600);
    expect(existsSync(join(inbox, 'req.json'))).toBe(false);
    expect(process.cwd()).toBe(here);
  });

  it('refuses a name that is not one plain name', () => {
    writeFileSync(join(inbox, 'req.json'), 'payload');
    for (const n of ['', '.', '..', '../x', 'a/b']) expect(takeFile(inbox, id(inbox), n, into, CAP)).toEqual({ ok: false, reason: 'not-plain' });
    expect(readdirSync(into)).toEqual([]);
  });

  it('refuses a symlink, a hard link, and a file over the cap, leaving the original', () => {
    writeFileSync(join(root, 'secret'), 'secret');
    symlinkSync(join(root, 'secret'), join(inbox, 's'));
    writeFileSync(join(inbox, 'h'), 'x');
    linkSync(join(inbox, 'h'), join(root, 'h2'));
    writeFileSync(join(inbox, 'big'), 'xxxxx');
    expect(takeFile(inbox, id(inbox), 's', into, CAP)).toEqual({ ok: false, reason: 'not-plain' });
    expect(takeFile(inbox, id(inbox), 'h', into, CAP)).toEqual({ ok: false, reason: 'not-plain' });
    expect(takeFile(inbox, id(inbox), 'big', into, 4)).toEqual({ ok: false, reason: 'too-big' });
    expect(readdirSync(inbox).sort()).toEqual(['big', 'h', 's']);
    expect(readdirSync(into)).toEqual([]);
  });

  it('says gone for a missing file', () => {
    expect(takeFile(inbox, id(inbox), 'nope', into, CAP)).toEqual({ ok: false, reason: 'gone' });
  });

  it('refuses a file that grows past the cap while it is copied, and removes the copy', () => {
    writeFileSync(join(inbox, 'req.json'), 'hello');
    const got = takeFile(inbox, id(inbox), 'req.json', into, 8, { afterOpen: () => appendFileSync(join(inbox, 'req.json'), 'abcdef') });
    expect(got).toEqual({ ok: false, reason: 'too-big' });
    expect(readdirSync(into)).toEqual([]);
    expect(readdirSync(inbox)).toEqual(['req.json']);
  });

  it('says moved when the folder is not the expected one, and leaves the original', () => {
    writeFileSync(join(inbox, 'req.json'), 'payload');
    const { dev, ino } = id(inbox);
    expect(takeFile(inbox, { dev, ino: ino + 1 }, 'req.json', into, CAP)).toEqual({ ok: false, reason: 'moved' });
    expect(existsSync(join(inbox, 'req.json'))).toBe(true);
  });

  it('says moved when the folder path is already a symlink to another folder', () => {
    const victim = join(root, 'victim');
    mkdirSync(victim);
    writeFileSync(join(victim, 'req.json'), 'victim data');
    const expected = id(inbox);
    renameSync(inbox, join(root, 'inbox-moved'));
    symlinkSync(victim, inbox);
    expect(takeFile(inbox, expected, 'req.json', into, CAP)).toEqual({ ok: false, reason: 'moved' });
    expect(readFileSync(join(victim, 'req.json'), 'utf8')).toBe('victim data');
  });

  it('a swap just before the unlink redirects nothing: the victim outside the folder survives', () => {
    writeFileSync(join(inbox, 'req.json'), 'payload');
    const victim = join(root, 'victim');
    mkdirSync(victim);
    writeFileSync(join(victim, 'req.json'), 'victim data');
    const moved = join(root, 'inbox-moved');
    const got = takeFile(inbox, id(inbox), 'req.json', into, CAP, {
      beforeUnlink: () => {
        renameSync(inbox, moved);
        symlinkSync(victim, inbox);
      },
    });
    expect(got.ok).toBe(true);
    expect(readFileSync(join(victim, 'req.json'), 'utf8')).toBe('victim data');
    expect(existsSync(join(moved, 'req.json'))).toBe(false);
  });

  it('a swap after the copy redirects nothing either', () => {
    writeFileSync(join(inbox, 'req.json'), 'payload');
    const victim = join(root, 'victim');
    mkdirSync(victim);
    writeFileSync(join(victim, 'req.json'), 'victim data');
    const got = takeFile(inbox, id(inbox), 'req.json', into, CAP, {
      afterCopy: () => {
        renameSync(inbox, join(root, 'inbox-moved'));
        symlinkSync(victim, inbox);
      },
    });
    expect(got.ok).toBe(true);
    expect(readFileSync(join(victim, 'req.json'), 'utf8')).toBe('victim data');
  });

  it('says moved when the file is replaced after the copy, and removes the copy', () => {
    writeFileSync(join(inbox, 'req.json'), 'payload');
    const got = takeFile(inbox, id(inbox), 'req.json', into, CAP, {
      afterCopy: () => {
        rmSync(join(inbox, 'req.json'));
        writeFileSync(join(inbox, 'req.json'), 'other');
      },
    });
    expect(got).toEqual({ ok: false, reason: 'moved' });
    expect(readFileSync(join(inbox, 'req.json'), 'utf8')).toBe('other');
    expect(readdirSync(into)).toEqual([]);
  });

  it('after a refusal the working folder, with its dev and ino, is unchanged', () => {
    const home = join(root, 'home');
    mkdirSync(home);
    process.chdir(home);
    const before = { cwd: process.cwd(), ...id('.') };
    writeFileSync(join(inbox, 'big'), 'xxxxx');
    expect(takeFile(inbox, id(inbox), 'big', into, 4)).toEqual({ ok: false, reason: 'too-big' });
    expect(takeFile(inbox, id(inbox), 'nope', into, CAP)).toEqual({ ok: false, reason: 'gone' });
    expect({ cwd: process.cwd(), ...id('.') }).toEqual(before);
  });

  it('throws GuardCwdLost when the original working folder is swapped while inside', () => {
    const home = join(root, 'home');
    mkdirSync(home);
    process.chdir(home);
    writeFileSync(join(inbox, 'req.json'), 'payload');
    expect(() =>
      takeFile(inbox, id(inbox), 'req.json', into, CAP, {
        beforeUnlink: () => {
          renameSync(home, join(root, 'home-away'));
          mkdirSync(home);
        },
      }),
    ).toThrow(GuardCwdLost);
  });

  it('throws GuardCwdLost when the original working folder is gone', () => {
    const home = join(root, 'home');
    mkdirSync(home);
    process.chdir(home);
    writeFileSync(join(inbox, 'req.json'), 'payload');
    expect(() => takeFile(inbox, id(inbox), 'req.json', into, CAP, { afterCopy: () => rmSync(home, { recursive: true }) })).toThrow(GuardCwdLost);
  });

  it('refuses a destination folder reached through a symlink', () => {
    writeFileSync(join(inbox, 'req.json'), 'payload');
    const link = join(root, 'work-link');
    symlinkSync(into, link);
    expect(takeFile(inbox, id(inbox), 'req.json', link, CAP)).toEqual({ ok: false, reason: 'io' });
    expect(existsSync(join(inbox, 'req.json'))).toBe(true);
  });
});
