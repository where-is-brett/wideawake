import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formsOf, isRecord, rewriteText, sortText } from './rename.ts';
import type { RenameConfig } from './rename.ts';

// Part 3: the run on a copy of this repository's tracked files; it is never made on the repository itself.
// The two names are built from pieces so that they stand nowhere in the tree (a name already in the tree is refused).
const script = fileURLToPath(new URL('./rename.ts', import.meta.url));
const GIT = '/usr/bin/git';
const FIRST = ['kestrel', 'nest'].join('-');
const SECOND = 'os' + 'prey';

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return env;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync(GIT, args, { cwd, encoding: 'utf8', env: cleanEnv(), maxBuffer: 1 << 28 });
}

const top = git(dirname(script), 'rev-parse', '--show-toplevel').trim();
const original = JSON.parse(readFileSync(join(top, 'scripts', 'rename-name.json'), 'utf8')) as RenameConfig;

function copyOfTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'rename-tree-'));
  made.push(root);
  for (const p of git(top, 'ls-files', '-z').split('\0').filter((x) => x !== '')) {
    let st;
    try {
      st = lstatSync(join(top, p));
    } catch {
      continue;
    }
    mkdirSync(dirname(join(root, p)), { recursive: true });
    if (st.isSymbolicLink()) symlinkSync(readlinkSync(join(top, p)), join(root, p));
    else copyFileSync(join(top, p), join(root, p));
  }
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'user.email', 't@example.test');
  git(root, 'config', 'commit.gpgsign', 'false');
  // A commit starts git's upkeep, which goes on by itself and can write here while afterAll removes the folder.
  git(root, 'config', 'gc.auto', '0');
  git(root, 'config', 'maintenance.auto', 'false');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'start');
  return root;
}

function run(root: string, args: string[]) {
  return spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8', env: cleanEnv(), maxBuffer: 1 << 28 });
}

function filesOf(root: string): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  for (const p of git(root, 'ls-files', '-z').split('\0').filter((x) => x !== '')) {
    if (p === 'scripts/rename-name.json') continue;
    let st;
    try {
      st = lstatSync(join(root, p));
    } catch {
      continue;
    }
    if (st.isSymbolicLink() || st.isDirectory()) continue;
    const buf = readFileSync(join(root, p));
    if (!buf.includes(0)) out.push({ path: p, text: buf.toString('utf8') });
  }
  return out;
}

// Every kept-class and record occurrence of the identifier word in the copy, as text to compare before and after a run.
// A record's column is pinned too (its file is not touched); a kept occurrence's column may move with an edit earlier on its line.
// A path is mapped back through the rename to cfg's name, so a moved file's kept text compares with its own before.
function pinned(root: string, cfg: RenameConfig): string[] {
  const out: string[] = [];
  const now = JSON.parse(readFileSync(join(root, 'scripts', 'rename-name.json'), 'utf8')) as RenameConfig;
  for (const { path: at, text } of filesOf(root)) {
    const path = rewriteText(at, at, now, formsOf(cfg.name, cfg.display));
    const lines = text.split('\n');
    for (const o of sortText(path, text, cfg)) {
      if (o.cls !== 'record' && !o.cls.startsWith('kept:')) continue;
      const seen = (lines[o.line - 1] ?? '').slice(o.col - 1, o.col - 1 + cfg.name.length);
      out.push(o.cls === 'record' ? `${path}:${o.line}:${o.col}: ${o.cls} ${seen}` : `${path}:${o.line}: ${o.cls} ${seen}`);
    }
  }
  return out.sort();
}

// Every occurrence of the old name's forms left in the copy, outside kept classes and records.
function leftovers(root: string, cfg: RenameConfig = original): string[] {
  const out: string[] = [];
  for (const p of git(root, 'ls-files', '-z').split('\0').filter((x) => x !== '')) {
    if (p === 'scripts/rename-name.json') continue;
    const st = lstatSync(join(root, p));
    const texts: [string, string][] = [[p, p]];
    if (st.isSymbolicLink()) texts.push([p, readlinkSync(join(root, p))]);
    else {
      const buf = readFileSync(join(root, p));
      if (!buf.includes(0)) texts.push([p, buf.toString('utf8')]);
    }
    for (const [path, text] of texts) {
      const lines = text.split('\n');
      for (const o of sortText(path, text, cfg)) {
        if (o.cls === 'record' || o.cls.startsWith('kept:')) continue;
        out.push(`${path}:${o.line}: ${(lines[o.line - 1] ?? '').trim().slice(0, 120)} [${o.cls}]`);
      }
    }
  }
  return out;
}

describe('rename on a copy of this repository', () => {
  it('--dry-run finds no unsorted occurrence', { timeout: 120_000 }, () => {
    const root = copyOfTree();
    const r = run(root, [SECOND, '--dry-run']);
    expect(r.stdout + r.stderr).toMatch(/^unsorted: 0$/m);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(git(root, 'status', '--porcelain')).toBe('');
  });

  it.each([FIRST, SECOND])('renames to %s in one commit, leaving only kept classes and records, and a second run changes nothing', { timeout: 120_000 }, (name) => {
    const root = copyOfTree();
    const before = git(root, 'rev-parse', 'HEAD').trim();
    const pinnedBefore = pinned(root, original);
    expect(pinnedBefore.length).toBeGreaterThan(500);
    const r = run(root, [name]);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(git(root, 'rev-parse', 'HEAD~1').trim()).toBe(before);
    expect(git(root, 'log', '-1', '--format=%B')).toBe(`Rename the working name to ${name}\n\n`);
    expect(git(root, 'status', '--porcelain')).toBe('');
    expect(JSON.parse(readFileSync(join(root, 'scripts/rename-name.json'), 'utf8')).name).toBe(name);
    expect(leftovers(root)).toEqual([]);
    expect(pinned(root, original)).toEqual(pinnedBefore);
    // The one known wrong sort: a core test looks for the project file's name in a refusal; that line stays as it was.
    const snippet = `/${original.name}/.test(s)`;
    const holds = (dir: string) => readFileSync(join(dir, 'core/scripts/test/checks.test.mjs'), 'utf8').split('\n').filter((l) => l.includes(snippet));
    expect(holds(top).length).toBeGreaterThan(0);
    expect(holds(root)).toEqual(holds(top));
    const after = git(root, 'rev-parse', 'HEAD').trim();
    const again = run(root, [name]);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toMatch(new RegExp(`already named ${name}`));
    expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(after);
    expect(git(root, 'status', '--porcelain')).toBe('');
  });

  it('chains: a first name, a second name, then a dry run for a third, with the identifier forms still pinned', { timeout: 180_000 }, () => {
    const THIRD = ['sand', 'piper'].join('');
    const root = copyOfTree();
    const pinnedBefore = pinned(root, original);
    expect(run(root, [FIRST]).status).toBe(0);
    const afterFirst = JSON.parse(readFileSync(join(root, 'scripts/rename-name.json'), 'utf8')) as RenameConfig;
    expect(afterFirst.name).toBe(FIRST);
    const second = run(root, [SECOND]);
    expect(second.status, second.stdout + second.stderr).toBe(0);
    expect(leftovers(root, afterFirst)).toEqual([]);
    expect(leftovers(root)).toEqual([]);
    expect(pinned(root, original)).toEqual(pinnedBefore);
    const third = run(root, [THIRD, '--dry-run']);
    expect(third.stdout + third.stderr).toMatch(/^unsorted: 0$/m);
    expect(third.status, third.stdout + third.stderr).toBe(0);
    expect(git(root, 'status', '--porcelain')).toBe('');
    expect(git(root, 'log', '-1', '--format=%s').trim()).toBe(`Rename the working name to ${SECOND}`);
  });
});

// Every place where the old identifier word stands in any case outside records, in a path or in a file's text.
function identifierLeft(root: string, word: string): string[] {
  const re = new RegExp(word.split('-').join('[-_ ]?'), 'i');
  const out: string[] = [];
  for (const p of git(root, 'ls-files', '-z').split('\0').filter((x) => x !== '')) {
    if (isRecord(p)) continue;
    if (re.test(p)) out.push(`path ${p}`);
    const st = lstatSync(join(root, p));
    const text = st.isSymbolicLink() ? readlinkSync(join(root, p)) : st.isDirectory() ? '' : readFileSync(join(root, p)).toString('latin1');
    const lines = text.split('\n');
    lines.forEach((l, i) => {
      if (re.test(l)) out.push(`${p}:${i + 1}: ${l.trim().slice(0, 120)}`);
    });
  }
  return out;
}

describe('rename --identifiers on a copy of this repository', () => {
  it('--dry-run finds no unsorted occurrence, and lists the identifier classes apart', { timeout: 120_000 }, () => {
    const root = copyOfTree();
    const r = run(root, [SECOND, '--identifiers', '--dry-run']);
    expect(r.stdout + r.stderr).toMatch(/^unsorted: 0$/m);
    expect(r.stdout).toMatch(/^identifier classes/m);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(git(root, 'status', '--porcelain')).toBe('');
  });

  it('renames the identifiers too: nothing of the old word is left outside records, and a second run changes nothing', { timeout: 180_000 }, () => {
    const root = copyOfTree();
    const before = git(root, 'rev-parse', 'HEAD').trim();
    const r = run(root, [SECOND, '--identifiers']);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(git(root, 'rev-parse', 'HEAD~1').trim()).toBe(before);
    expect(git(root, 'status', '--porcelain')).toBe('');
    const cfg = JSON.parse(readFileSync(join(root, 'scripts/rename-name.json'), 'utf8')) as RenameConfig;
    expect(cfg.name).toBe(SECOND);
    expect(cfg.identifier).toBe(SECOND);
    expect(identifierLeft(root, original.identifier)).toEqual([]);
    const after = git(root, 'rev-parse', 'HEAD').trim();
    const again = run(root, [SECOND, '--identifiers']);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toMatch(new RegExp(`already named ${SECOND}`));
    expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(after);
    expect(git(root, 'status', '--porcelain')).toBe('');
  });
});
