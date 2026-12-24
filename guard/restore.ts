// `restore`: puts a project's main checkout back on the head of the guard's signed ledger. Whatever main held that
// the ledger does not know is kept on a stray branch; whatever bends git's reading of the repository is moved aside,
// and so is a second name of main (second-main.ts).
// The order matters: the ledger is verified, then `.git` is cleaned with the file system alone (no git process runs
// while anything in it can still bend git), then git runs, then what stands in the checkout is held against the signed
// head (checkout.ts), then main is confirmed with the guard's own reader.
// Every git command runs with an explicit git folder, work tree and cwd, with replace objects, hooks and fsmonitor
// off, and without the attributes of the system, the user or `.git`. While files are written, attributes come from the
// signed head and not from the checkout.
import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { named, putRight, toGo } from './checkout.ts';
import { type Checked, headFiles } from './head-objects.ts';
import { readChain } from './ledger.ts';
import { commitOfMain, NotMain } from './main-commit.ts';
import { readMain } from './main-reader.ts';
import type { Pins } from './pins.ts';
import { walkDir } from './safe-path.ts';
import { cleanAt, cutPackedRefs, exists, filesAsIndex, headBranch, keepHead, keepStray, type Moves, moveSecondNames, NOT_ON_MAIN, ownFolder, writeBeside } from './second-main.ts';
import { headLine } from './watch.ts';

const MAIN = 'refs/heads/main';
const HEADER = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\](.*)$/;
const WATCHED = new Set(['core', 'extensions']);
const PROGRAM_KEYS = new Set([
  'fsmonitor', 'hookspath', 'editor', 'pager', 'sshcommand', 'askpass', 'gitproxy', 'attributesfile', 'excludesfile', 'worktree', 'alternaterefscommand',
]);
const USER_KEY = /^(name|email)\s*=\s*([^\\"#;]*?)\s*$/i;

/**
 * `told` is there when a second name of main, HEAD, rules in `.git/info/attributes` or files that were not what was
 * signed were moved: one line for each, and one for all the files.
 */
export type RestoreResult = { ok: true; stray?: string; told?: string[] } | { ok: false; why: string };

const ATTRIBUTES_MOVED = 'the rules in .git/info/attributes were moved aside';

const MAX_OUTPUT = 16 * 1024 * 1024;

/**
 * One git command; its output as bytes. `outBytes` makes room for an object larger than the usual output. With
 * `attributesOf` the attributes come from that commit alone, and with `objects` all objects from that folder alone.
 */
function bytesGit(repo: string, args: string[], input?: string | Buffer, outBytes = 0, attributesOf?: string, objects?: string): Buffer {
  const env: Record<string, string> = {
    PATH: '/usr/bin:/bin',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    HOME: process.env.HOME ?? '/var/empty',
    LC_ALL: 'C',
  };
  if (attributesOf !== undefined) env.GIT_ATTR_SOURCE = attributesOf;
  if (objects !== undefined) env.GIT_OBJECT_DIRECTORY = objects;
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
    { cwd: repo, env, input, timeout: 120_000, maxBuffer: Math.max(MAX_OUTPUT, outBytes), stdio: ['pipe', 'pipe', 'pipe'], shell: false },
  );
}

/** One git command; its output as git gave it. */
const rawGit = (repo: string, args: string[], input?: string): string => bytesGit(repo, args, input).toString('utf8');

const runGit = (repo: string, args: string[], input?: string): string => rawGit(repo, args, input).trim();

/** Output that is one line over and over, as that line once; any other output as it is. */
const onceIfSame = (out: string): string => {
  const [first, ...rest] = out.match(/[^\n]*\n/g) ?? [];
  return first !== undefined && rest.every((l) => l === first) && out.endsWith('\n') ? first : out;
};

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

/** Whether git would find a rule in an attributes file, through a link as well: a line that is not empty and no comment. */
function holdsRule(path: string): boolean {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    // It is not there, or git cannot read it either.
    return false;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return false;
    // Line by line: one search over the whole text can take hours on a file made for it.
    return st.size > MAX_OUTPUT || readFileSync(fd, 'latin1').split('\n').some((line) => /^[ \t\r]*[^ \t\r#]/.test(line));
  } finally {
    closeSync(fd);
  }
}

/**
 * Cleans `.git` with the file system alone: the config rebuilt, and what bends git's reading moved aside, not deleted.
 * `begun` is called before the first change, so that a failure in the middle is not told as if nothing had changed;
 * `rules` once rules in `info/attributes` have moved.
 */
function cleanGitDir(repoPath: string, baseline: string[], time: number, begun: () => void, rules: () => void): void {
  const git = join(repoPath, '.git');
  // `refs` and `objects` must be real folders: moving things under a link would act on its target.
  for (const d of ['refs', 'objects']) {
    if (exists(join(git, d)) && lstatSync(join(git, d)).isSymbolicLink()) throw new Error(`.git/${d} is a link`);
  }
  const aside = join(git, `guard-restored-${time}`);
  const place = (): void => {
    ownFolder(aside, `.git/guard-restored-${time}`);
    begun();
  };
  // Packed replacements first: another git may hold the lock on them, and that refusal has to come before any change.
  const replacement = (ref: string): boolean => ref.startsWith('refs/replace/');
  cutPackedRefs(git, replacement, (removed) => {
    place();
    writeFileSync(join(aside, 'packed-refs-replace'), removed, { flag: 'wx', mode: 0o600, encoding: 'latin1' });
  });
  // Then the config: no git may run as long as it can name an extension or a program.
  const configPath = join(git, 'config');
  const config = exists(configPath) ? readFileSync(configPath, 'utf8') : '';
  const mended = mendConfig(config, baseline);
  if (mended !== config) {
    place();
    writeFileSync(join(aside, 'config'), config, { flag: 'wx', mode: 0o600 });
    writeBeside(git, 'config', mended);
  }
  const ruled = holdsRule(join(git, 'info', 'attributes'));
  // A link where `info` or `objects/info` should be is moved as the link itself; its target is never touched.
  for (const [link, name] of [
    [join(git, 'info'), 'info'],
    [join(git, 'objects', 'info'), 'objects-info'],
  ] as const) {
    if (!exists(link) || !lstatSync(link).isSymbolicLink()) continue;
    place();
    renameSync(link, join(aside, name));
    if (ruled && name === 'info') rules();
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
    if (ruled && name === 'attributes') rules();
  }
}

/**
 * Restores main of the pinned repository, `p.repo`, to the head of the ledger copy, verified under every pinned
 * guard key. A refusal before the clean changes nothing. A refusal after it leaves `.git` cleaned; its `why` says
 * whether main moved, and what became of a second name of it.
 */
export function restore(p: Pins, opts: { now?: () => number } = {}): RestoreResult {
  const time = (opts.now ?? Date.now)();
  const repoPath = p.repo;
  const gitDir = join(repoPath, '.git');
  const git = (args: string[], input?: string): string => runGit(repoPath, args, input);
  let head = '';
  let cleaned = false;
  let mainMoved = false;
  let stray: string | undefined;
  const moves: Moves = { told: [], mainMade: false, headMoved: false };
  const toldMoves = (): string => moves.told.map((t) => `; ${t}`).join('');
  // The next run finds main at the head and has no word of it.
  const toldStray = (): string => (mainMoved && stray !== undefined ? `; the stray commits are on ${stray}` : '');

  function fail(why: string): RestoreResult {
    if (!cleaned) return { ok: false, why };
    const main = mainMoved ? ' and main was moved to the head' : moves.mainMade ? '' : ' and main is unchanged';
    return { ok: false, why: `${why}${toldStray()}; the .git folder was cleaned${main}${toldMoves()}${keepHead(git, gitDir, head, time, moves)}` };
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
    head = hl.new;

    // (b) .git cleaned, no git process at all
    cleanGitDir(
      repoPath,
      p.configBaseline,
      time,
      () => (cleaned = true),
      () => moves.told.push(ATTRIBUTES_MOVED),
    );
    cleaned = true;

    // (c) a clean checkout on main, then the stray branch, main and the tree
    if (runGit(repoPath, ['cat-file', '-t', head]).split('\n')[0] !== 'commit') return fail('the head commit is not a commit');
    // Before anything of git's moves: what would be written must be what was signed.
    const objects = new Map<string, Checked>();
    const found = headFiles((args, input, outBytes) => bytesGit(repoPath, args, input, outBytes), head, objects);
    if ('bad' in found) {
      return fail(found.tooBig ? `git says that ${found.bad} is over 128 MB, too large to be checked here; nothing in the checkout was moved; if that file is not so large, its object in .git was changed` : `the head does not match its hash at ${found.bad}`);
    }
    // Second names of main go first: while one is there, what git calls main may be it.
    moveSecondNames({ repo: repoPath, git, head, time, moves });
    try {
      // One step only: on a disk that ignores case, a main that leads to Main leads to itself, and git would find no end.
      runGit(repoPath, ['symbolic-ref', '-q', '--no-recurse', MAIN]);
      return fail(`${MAIN} is a symbolic ref; put it right with git update-ref --no-deref ${MAIN} ${head}`);
    } catch (e) {
      if ((e as { status?: number }).status !== 1) throw e;
    }
    if (headBranch(gitDir) !== MAIN) return fail(NOT_ON_MAIN);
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
    // The commit the files are moved from: main's, or else the head or one a branch holds, if the checkout stands there.
    let base = current;
    if (runGit(repoPath, ['status', '--porcelain', '--untracked-files=no']) !== '') {
      // An attributes file that somebody has put into the checkout makes git take a sound file for changed. What is as
      // the index has it by the head's own attributes holds nothing that would be lost either.
      const byHead = (args: string[], input?: string): string => bytesGit(repoPath, args, input, 0, head).toString('utf8').trim();
      const held = cleanAt(git, head) ?? cleanAt(byHead, head);
      if (held === undefined) return fail('the checkout is dirty; put the changed files back, or commit them with git commit -a, and run restore again: that commit is then kept on a stray branch');
      base = held;
    }
    const gone = base === head ? [] : toGo((args) => bytesGit(repoPath, args), base, head);
    const known = chain.lines.some((l) => l.new === current);
    const own = known ? undefined : keepStray(git, gitDir, current, time);
    stray = own?.stray;
    if (current !== head) {
      runGit(repoPath, ['update-ref', MAIN, head, current]);
      mainMoved = true;
    }
    if (base !== head) {
      try {
        // read-tree takes a file for changed when only its time is not the index's. What stops the refresh stops
        // read-tree as well, and that says what it was.
        // The refresh goes by the attributes the files were written with, those in the checkout.
        filesAsIndex(git);
        bytesGit(repoPath, ['read-tree', '-m', '-u', base, head], undefined, 0, head);
      } catch (e) {
        let files = '';
        try {
          if (mainMoved) {
            runGit(repoPath, ['update-ref', MAIN, current, head]);
            mainMoved = false;
            // Only a stray branch made here: one that was there already may be what holds a second name's commit.
            if (own?.made) runGit(repoPath, ['update-ref', '--no-deref', '-d', `refs/heads/${own.stray}`, current]);
          }
          // git writes the files first and the index last, so it can stop with some files the head's and the index not.
          if (!filesAsIndex(git)) files = "; some files may already be the head's: commit them with git commit -a, and run restore again: that commit is then kept on a stray branch";
        } catch {
          // the original failure is the one to report
        }
        throw new Error(`${(e as Error).message}; if git names an untracked file, move it out of the checkout and run restore again${files}`);
      }
    }

    // (d) the checkout held against the signed head, whether or not git has written, with what is wrong put right once,
    // and main confirmed with the guard's own reader. Here the config has no say in line endings, since nobody has signed
    // it. Before, it has: git must read the files as it wrote them, or takes sound ones for changed.
    const aside = `guard-restored-${time}/checkout`;
    const fault = putRight(
      (args, input, outBytes, folder) => bytesGit(repoPath, ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', ...args], input, outBytes, head, folder),
      repoPath,
      found.files,
      gone,
      objects,
      join(gitDir, aside),
      (moved) => moves.told.push(`${named(moved)} ${moved.length === 1 ? 'was not what was signed; it was' : 'were not what was signed; they were'} moved into .git/${aside}`),
    );
    if (fault !== null) return fail(`main is at the head, but ${fault}`);
    const reading = readMain(p);
    if (reading.seen !== head || reading.signs.length > 0) {
      return fail(reading.signs.length > 0 ? `signs left: ${reading.signs.join(', ')}` : `main reads as ${reading.seen}, not the head`);
    }

    // (e) a notice for the guard's inbox; its name does not end in .json, so the guard never takes it for a request
    try {
      // The guard takes a notice only from a commit it has read itself, or from the head. With no main there it read none.
      const from = moves.mainMade ? head : current;
      writeBeside(p.inbox, `restore-${time}.notice`, JSON.stringify({ kind: 'restore', project: p.project, from, to: head, stray: stray ?? null, time }));
    } catch (e) {
      return { ok: false, why: `restored, but the notice could not be written: ${(e as Error).message}${toldStray()}${toldMoves()}` };
    }
    return { ok: true, ...(stray === undefined ? {} : { stray }), ...(moves.told.length === 0 ? {} : { told: moves.told }) };
  } catch (e) {
    return fail((e as Error).message);
  }
}
