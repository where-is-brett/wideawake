// `restore`: puts a project's main checkout back on the head of the guard's signed ledger. Whatever main held that
// the ledger does not know is kept on a stray branch; whatever bends git's reading of the repository is moved aside.
// The order matters: the ledger is verified, then `.git` is cleaned with the file system alone (no git process runs
// while anything in it can still bend git), then git runs, then the result is confirmed with the guard's own reader.
// Every git command runs with an explicit git folder, work tree and cwd, with replace objects, hooks, fsmonitor and
// attributes off.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readChain } from './ledger.ts';
import { commitOfMain, NotMain } from './main-commit.ts';
import { readMain } from './main-reader.ts';
import type { Pins } from './pins.ts';
import { walkDir } from './safe-path.ts';
import { headLine } from './watch.ts';

const MAIN = 'refs/heads/main';
const NO_SUCH_REF = '0'.repeat(40);
const HEADER = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\](.*)$/;
const WATCHED = new Set(['core', 'extensions']);
const PROGRAM_KEYS = new Set([
  'fsmonitor', 'hookspath', 'editor', 'pager', 'sshcommand', 'askpass', 'gitproxy', 'attributesfile', 'excludesfile', 'worktree', 'alternaterefscommand',
]);
const USER_KEY = /^(name|email)\s*=\s*([^\\"#;]*?)\s*$/i;

export type RestoreResult = { ok: true; stray?: string } | { ok: false; why: string };

/** One git command; its output as git gave it. */
function rawGit(repo: string, args: string[], input?: string): string {
  const env: Record<string, string> = {
    PATH: '/usr/bin:/bin',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    HOME: process.env.HOME ?? '/var/empty',
    LC_ALL: 'C',
  };
  if (process.env.DEVELOPER_DIR !== undefined) env.DEVELOPER_DIR = process.env.DEVELOPER_DIR;
  return execFileSync(
    '/usr/bin/git',
    [
      `--git-dir=${join(repo, '.git')}`,
      `--work-tree=${repo}`,
      '--no-replace-objects',
      '--no-pager',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.attributesFile=/dev/null',
      ...args,
    ],
    { cwd: repo, env, encoding: 'utf8', input, timeout: 120_000, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'], shell: false },
  );
}

const runGit = (repo: string, args: string[], input?: string): string => rawGit(repo, args, input).trim();

/** Output that is one line over and over, as that line once; any other output as it is. */
const onceIfSame = (out: string): string => {
  const [first, ...rest] = out.match(/[^\n]*\n/g) ?? [];
  return first !== undefined && rest.every((l) => l === first) && out.endsWith('\n') ? first : out;
};

const exists = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
};

/** Writes a file so that no reader sees it half done: a random dot name made with O_EXCL (never through a link), then a rename. */
function writeBeside(dir: string, name: string, text: string): void {
  const tmp = join(dir, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, text, { flag: 'wx', mode: 0o644 });
    renameSync(tmp, join(dir, name));
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to remove
    }
    throw e;
  }
}

const quote = (s: string): string => s.replaceAll('\\', '\\\\').replaceAll('"', '\\"');

/**
 * The config rebuilt from an allowlist, never edited: the pins' `core` and `extensions` lines, and the user's name and
 * email. Every other section is dropped: includes, filter, diff and merge drivers, remotes (they can name programs),
 * and a header with anything after its bracket, which git goes on reading. A line ending in a backslash is dropped
 * with the line it continues into.
 */
export function mendConfig(text: string, baseline: string[]): string {
  const user: string[] = [];
  let inUser = false;
  let continued = false;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    const wasContinuation = continued;
    continued = line.endsWith('\\');
    if (wasContinuation) continue;
    const m = HEADER.exec(line);
    if (m !== null) {
      inUser = m[3]!.trim() === '' && m[2] === undefined && m[1]!.toLowerCase() === 'user';
      continue;
    }
    if (line.startsWith('[')) {
      inUser = false;
      continue;
    }
    if (!inUser) continue;
    const k = USER_KEY.exec(line);
    if (k !== null) user.push(`${k[1]!.toLowerCase()} = ${k[2]}`);
  }
  let out = user.length === 0 ? '' : `[user]\n${user.map((l) => `\t${l}\n`).join('')}`;
  const bySection = new Map<string, string[]>();
  for (const entry of baseline) {
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const section = entry.slice(0, tab);
    if (!WATCHED.has(section.split('.')[0]!)) continue;
    // Program, path and hook keys are never put back, even from the pins.
    if (section === 'core' && PROGRAM_KEYS.has(entry.slice(tab + 1).split('=')[0]!.trim().toLowerCase())) continue;
    bySection.set(section, [...(bySection.get(section) ?? []), entry.slice(tab + 1)]);
  }
  for (const [section, lines] of bySection) {
    const dot = section.indexOf('.');
    out += dot < 0 ? `[${section}]\n` : `[${section.slice(0, dot)} "${quote(section.slice(dot + 1))}"]\n`;
    for (const l of lines) out += `\t${l}\n`;
  }
  return out;
}

/** packed-refs without its refs/replace lines (and their peeled lines); the removed lines, or null when none. */
function stripPackedReplace(text: string): { kept: string; removed: string } | null {
  const kept: string[] = [];
  const removed: string[] = [];
  let dropping = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('^')) {
      (dropping ? removed : kept).push(line);
      continue;
    }
    dropping = line.length > 41 && line[40] === ' ' && line.slice(41).startsWith('refs/replace/');
    (dropping ? removed : kept).push(line);
  }
  return removed.length === 0 ? null : { kept: kept.join('\n'), removed: removed.join('\n') + '\n' };
}

/** Cleans `.git` with the file system alone: the config rebuilt, and what bends git's reading moved aside, not deleted. */
function cleanGitDir(repoPath: string, baseline: string[], time: number): void {
  const git = join(repoPath, '.git');
  // `refs` and `objects` must be real folders: moving things under a link would act on its target.
  for (const d of ['refs', 'objects']) {
    if (exists(join(git, d)) && lstatSync(join(git, d)).isSymbolicLink()) throw new Error(`.git/${d} is a link`);
  }
  const aside = join(git, `guard-restored-${time}`);
  let made = false;
  const place = (): void => {
    if (!made) mkdirSync(aside, { recursive: true, mode: 0o700 });
    made = true;
  };
  // The config first: nothing else is trusted as long as it can name an extension or a program.
  const configPath = join(git, 'config');
  const config = exists(configPath) ? readFileSync(configPath, 'utf8') : '';
  const mended = mendConfig(config, baseline);
  if (mended !== config) {
    place();
    writeFileSync(join(aside, 'config'), config, { flag: 'wx', mode: 0o600 });
    writeBeside(git, 'config', mended);
  }
  // A link where `info` or `objects/info` should be is moved as the link itself; its target is never touched.
  for (const [link, name] of [
    [join(git, 'info'), 'info'],
    [join(git, 'objects', 'info'), 'objects-info'],
  ] as const) {
    if (!exists(link) || !lstatSync(link).isSymbolicLink()) continue;
    place();
    renameSync(link, join(aside, name));
  }
  for (const [from, name] of [
    [join(git, 'refs', 'replace'), 'replace'],
    [join(git, 'info', 'grafts'), 'grafts'],
    [join(git, 'info', 'attributes'), 'attributes'],
    [join(git, 'objects', 'info', 'alternates'), 'alternates'],
    [join(git, 'objects', 'info', 'commit-graph'), 'commit-graph'],
    [join(git, 'objects', 'info', 'commit-graphs'), 'commit-graphs'],
    [join(git, 'reftable'), 'reftable'],
    [join(git, 'commondir'), 'commondir'],
    [join(git, 'shallow'), 'shallow'],
    [join(git, 'config.worktree'), 'config.worktree'],
  ] as const) {
    if (!exists(from)) continue;
    place();
    renameSync(from, join(aside, name));
  }
  const packedPath = join(git, 'packed-refs');
  if (exists(packedPath)) {
    const split = stripPackedReplace(readFileSync(packedPath, 'utf8'));
    if (split !== null) {
      place();
      writeFileSync(join(aside, 'packed-refs-replace'), split.removed, { flag: 'wx', mode: 0o600 });
      writeBeside(git, 'packed-refs', split.kept);
    }
  }
}

const utcDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10).replaceAll('-', '');

/**
 * Restores main of the pinned repository, `p.repo`, to the head of the ledger copy, verified under every pinned
 * guard key. A refusal before the clean changes nothing. A refusal after it leaves `.git` cleaned; its `why` says
 * whether main moved.
 */
export function restore(p: Pins, opts: { now?: () => number } = {}): RestoreResult {
  const now = opts.now ?? Date.now;
  const repoPath = p.repo;
  let cleaned = false;
  let mainMoved = false;

  function fail(why: string): RestoreResult {
    if (!cleaned) return { ok: false, why };
    return { ok: false, why: `${why}; the .git folder was cleaned and main ${mainMoved ? 'was moved to the head' : 'is unchanged'}` };
  }

  try {
    // (0) the folder is the pinned repository, and its .git the pinned real folder (no link, no gitdir file)
    try {
      closeSync(walkDir(repoPath, { dev: p.repoDev, ino: p.repoIno }));
      const g = lstatSync(join(repoPath, '.git'));
      if (!g.isDirectory()) throw new Error('.git is not a real folder');
      closeSync(walkDir(join(repoPath, '.git'), { dev: p.gitDev, ino: p.gitIno }));
    } catch {
      return fail('the repository or its .git is not the pinned one');
    }

    // (a) the ledger, verified; the head is the last line that is not a key line
    const chain = readChain(join(p.outbox, 'ledger.jsonl'), p.guardPubs);
    if (!chain.ok) return fail(`the ledger copy does not verify: ${chain.why}`);
    if (chain.lines.length === 0) return fail('the ledger copy has no lines');
    const hl = headLine(chain.lines);
    if (hl.project !== p.project) return fail('the ledger is for another project');
    const head = hl.new;

    // (b) .git cleaned, no git process at all
    const time = now();
    cleanGitDir(repoPath, p.configBaseline, time);
    cleaned = true;

    // (c) a clean checkout on main, then the stray branch, main and the tree
    if (runGit(repoPath, ['cat-file', '-t', head]).split('\n')[0] !== 'commit') return fail('the head commit is not a commit');
    try {
      runGit(repoPath, ['symbolic-ref', '-q', MAIN]);
      return fail(`${MAIN} is a symbolic ref`);
    } catch (e) {
      if ((e as { status?: number }).status !== 1) throw e;
    }
    if (runGit(repoPath, ['symbolic-ref', '-q', 'HEAD']) !== MAIN) return fail('the checkout is not on main');
    // Before anything compares with main: a tag or another branch must not answer for it. A main packed twice at one
    // commit leaves no doubt which commit it is, so main still moves; the reader names the duplicate at the end.
    let current: string;
    try {
      current = commitOfMain((args) => onceIfSame(rawGit(repoPath, args)));
    } catch (e) {
      const second = e instanceof NotMain ? [...e.listed.matchAll(/^\S+ \S+ (refs\/heads\/main) /gim)].map((m) => m[1]!).filter((n) => n !== MAIN) : [];
      if (second.length > 0) return fail(`a branch has the name main in other letters: ${second.join(', ')}`);
      throw e;
    }
    // Assume-unchanged and skip-worktree bits could hide a changed file from the dirty check: clear them first.
    const flagged = runGit(repoPath, ['ls-files', '-v', '-z'])
      .split('\0')
      .filter((e) => /^[a-zS] /.test(e))
      .map((e) => e.slice(2));
    if (flagged.length > 0) runGit(repoPath, ['update-index', '--no-assume-unchanged', '--no-skip-worktree', '-z', '--stdin'], flagged.join('\0') + '\0');
    if (runGit(repoPath, ['status', '--porcelain', '--untracked-files=no']) !== '') return fail('the checkout is dirty');
    const known = chain.lines.some((l) => l.new === current);
    let stray: string | undefined;
    if (!known) {
      stray = `stray/${utcDate(time)}-${current.slice(0, 7)}`;
      if (runGit(repoPath, ['for-each-ref', '--format=%(refname)', `refs/heads/${stray}`]) !== '') return fail(`${stray} already exists`);
      runGit(repoPath, ['update-ref', `refs/heads/${stray}`, current, NO_SUCH_REF]);
    }
    if (current !== head) {
      runGit(repoPath, ['update-ref', MAIN, head, current]);
      mainMoved = true;
      try {
        runGit(repoPath, ['read-tree', '-m', '-u', current, head]);
      } catch (e) {
        try {
          runGit(repoPath, ['update-ref', MAIN, current, head]);
          mainMoved = false;
          if (stray !== undefined) runGit(repoPath, ['update-ref', '-d', `refs/heads/${stray}`, current]);
        } catch {
          // the original failure is the one to report
        }
        throw e;
      }
    }

    // (d) confirmed with the guard's own reader
    const reading = readMain(p);
    if (reading.seen !== head || reading.signs.length > 0) {
      return fail(reading.signs.length > 0 ? `signs left: ${reading.signs.join(', ')}` : `main reads as ${reading.seen}, not the head`);
    }

    // (e) a notice for the guard's inbox; its name does not end in .json, so the guard never takes it for a request
    try {
      writeBeside(p.inbox, `restore-${time}.notice`, JSON.stringify({ kind: 'restore', project: p.project, from: current, to: head, stray: stray ?? null, time }));
    } catch (e) {
      return { ok: false, why: `restored, but the notice could not be written: ${(e as Error).message}` };
    }
    return stray === undefined ? { ok: true } : { ok: true, stray };
  } catch (e) {
    return fail((e as Error).message);
  }
}
