// The guard's own git: /usr/bin/git against the guard's bare repository, with settings that keep a hostile
// bundle from reaching config, hooks, replace objects or a terminal. Nothing is inherited from the environment.
// Standing rule: always an explicit `--git-dir` and an explicit `cwd`, never a shell.
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const GLOBALS = [
  '--no-replace-objects',
  '--no-lazy-fetch',
  '--no-pager',
  '-c',
  'transfer.fsckObjects=true',
  '-c',
  'fetch.fsckObjects=true',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'maintenance.auto=false',
  '-c',
  'gc.auto=0',
  '-c',
  'log.showSignature=false',
  // No commit-graph: a changed one could give a commit other parents and so make it a step forward.
  '-c',
  'core.commitGraph=false',
  // Only bundles are fetched, by path; git's own guard against local-path transports is not wanted here.
  '-c',
  'protocol.file.allow=always',
];

export const GIT_TIMEOUT_MS = 120_000;
export const GIT_MAX_BUFFER = 16 * 1024 * 1024;

/** `extraEnv` may carry only git's own config-through-environment variables (GIT_CONFIG_COUNT, _KEY_n, _VALUE_n). */
export type GitOptions = { work: string; input?: Buffer | string; extraEnv?: Record<string, string> };

const EXTRA_ENV_KEY = /^GIT_CONFIG_(COUNT|KEY_[0-9]+|VALUE_[0-9]+)$/;

/** The environment, built from scratch. HOME is an empty folder inside `work`. */
export function gitGuardEnv(work: string): Record<string, string> {
  const home = join(work, 'git-home');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  return {
    PATH: '/usr/bin:/bin',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_NO_LAZY_FETCH: '1',
    // Nor a grafts file, which changes the parents too. A path that cannot be there, because git warns about any file it can open.
    GIT_GRAFT_FILE: '/dev/null/none',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    HOME: home,
    LC_ALL: 'C',
  };
}

function checkedExtraEnv(extra: Record<string, string> | undefined): Record<string, string> {
  for (const k of Object.keys(extra ?? {})) if (!EXTRA_ENV_KEY.test(k)) throw new Error(`git: environment variable ${k} is not allowed`);
  return extra ?? {};
}

/** Runs git in the guard's bare repository and returns stdout. Throws on a non-zero exit, a timeout or too much output. */
export function gitGuard(repo: string, args: string[], opts: GitOptions): string {
  return execFileSync('/usr/bin/git', [`--git-dir=${repo}`, ...GLOBALS, ...args], {
    cwd: repo,
    env: { ...gitGuardEnv(opts.work), ...checkedExtraEnv(opts.extraEnv) },
    encoding: 'utf8',
    input: opts.input,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
  });
}

export const GIT_ASYNC_TIMEOUT_MS = 60_000;

/** The same git, run without blocking the process: for the push, which waits on the network. */
export function gitGuardAsync(repo: string, args: string[], opts: GitOptions): Promise<string> {
  const env = { ...gitGuardEnv(opts.work), ...checkedExtraEnv(opts.extraEnv) };
  return new Promise((resolve, reject) => {
    const child = execFile(
      '/usr/bin/git',
      [`--git-dir=${repo}`, ...GLOBALS, ...args],
      { cwd: repo, env, encoding: 'utf8', timeout: GIT_ASYNC_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, shell: false },
      (err, stdout) => (err === null ? resolve(stdout) : reject(err)),
    );
    child.stdin?.end(opts.input);
  });
}
