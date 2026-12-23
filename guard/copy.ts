// The guard's signed copy on GitHub. The guard makes the App's JWT, swaps it for an installation token, and pushes
// two refs of its own repository: main, and guard/ledger, which holds the ledger. The token goes to git only through
// the environment (http.extraHeader), never into arguments, a url, a log or a file. Pushes are fast-forward only.
import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { gitGuard, gitGuardAsync, type GitOptions } from './git.ts';
import { chainOf } from './ledger.ts';
import { commitOfMain } from './main-commit.ts';
import type { Pins } from './pins.ts';
import { headLine } from './watch.ts';

export const GITHUB_API = 'https://api.github.com';
const LOCAL_API = /^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/;
// GitHub's published pattern for an installation token, held to the whole string. It covers both forms: the short
// opaque one, and ghs_APPID_JWT, which is about 520 characters long and varies. GitHub states no maximum; this one
// is 2048 characters, prefix included.
const TOKEN_SHAPE = /^ghs_[A-Za-z0-9._-]{36,2044}$/;
const TOKEN_REFRESH_MARGIN_MS = 300_000;

const b64 = (v: unknown): string => Buffer.from(JSON.stringify(v), 'utf8').toString('base64url');

/** The App's JWT, RS256. `nowMs` is in milliseconds. iat is 60 s in the past, exp 9 minutes ahead. */
export function appJwt(appId: string, pem: string | KeyObject, nowMs: number): string {
  const key = typeof pem === 'string' ? createPrivateKey(pem) : pem;
  if (key.type !== 'private' || key.asymmetricKeyType !== 'rsa') throw new Error('copy: the App key must be an RSA private key');
  const now = Math.floor(nowMs / 1000);
  const body = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iat: now - 60, exp: now + 540, iss: appId })}`;
  return `${body}.${sign('sha256', Buffer.from(body, 'utf8'), key).toString('base64url')}`;
}

export type FetchFn = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; redirect: 'error'; signal: AbortSignal },
) => Promise<{ status: number; text(): Promise<string> }>;

const TOKEN_TIMEOUT_MS = 15_000;
const TOKEN_BODY_CAP = 8 * 1024;

/** Swaps the JWT for an installation token. `apiBase` is api.github.com, or 127.0.0.1 only with `allowLocal`. */
export async function installationToken(
  fetchFn: FetchFn,
  apiBase: string,
  jwt: string,
  installationId: string,
  opts: { allowLocal?: boolean; timeoutMs?: number } = {},
): Promise<{ token: string; expires: number }> {
  if (apiBase !== GITHUB_API && !(opts.allowLocal === true && LOCAL_API.test(apiBase))) throw new Error('copy: apiBase is not allowed');
  if (!/^[0-9]+$/.test(installationId)) throw new Error('copy: installationId must be digits');
  const res = await fetchFn(`${apiBase}/app/installations/${installationId}/access_tokens`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    body: '{"permissions":{"contents":"write"}}',
    redirect: 'error',
    signal: AbortSignal.timeout(opts.timeoutMs ?? TOKEN_TIMEOUT_MS),
  });
  if (res.status !== 201) throw new Error(`copy: the token endpoint answered ${res.status}`);
  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > TOKEN_BODY_CAP) throw new Error('copy: the token answer is too large');
  let body: { token?: unknown; expires_at?: unknown };
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    throw new Error('copy: the token answer is not JSON');
  }
  if (typeof body.token !== 'string' || !TOKEN_SHAPE.test(body.token)) throw new Error('copy: the token is malformed');
  const expires = typeof body.expires_at === 'string' ? Date.parse(body.expires_at) : NaN;
  if (!Number.isFinite(expires)) throw new Error('copy: expires_at is malformed');
  return { token: body.token, expires };
}

/** A token function that caches the installation token until 5 minutes before it expires. */
export function cachedTokenFn(o: {
  fetchFn: FetchFn;
  apiBase: string;
  appId: string;
  installationId: string;
  pem: string | KeyObject;
  now: () => number;
  allowLocal?: boolean;
}): () => Promise<string> {
  let cached: { token: string; expires: number } | undefined;
  return async () => {
    const t = o.now();
    if (cached !== undefined && t < cached.expires - TOKEN_REFRESH_MARGIN_MS) return cached.token;
    cached = await installationToken(o.fetchFn, o.apiBase, appJwt(o.appId, o.pem, t), o.installationId, { allowLocal: o.allowLocal });
    return cached.token;
  };
}

export type GitRunner = (repo: string, args: string[], opts: GitOptions) => string;
export type GitRunnerAsync = (repo: string, args: string[], opts: GitOptions) => Promise<string>;

export type CopyContext = {
  target: Pins['target'];
  guardRepo: string;
  ledgerPath: string;
  work: string;
  /** Replaceable in tests, to look at the arguments. */
  run?: GitRunner;
  runAsync?: GitRunnerAsync;
};

export type CopyResult = { pushed: boolean; behind: number; error?: 'ledger-branch-diverged' | 'main-not-head' | 'token' | 'push-failed' };

const AUTHOR = 'guard <guard@localhost>';
const STATE = 'copy-state.json';

function readConfirmed(work: string): number {
  try {
    const v = (JSON.parse(readFileSync(join(work, STATE), 'utf8')) as { confirmed?: unknown }).confirmed;
    return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
  } catch {
    return 0;
  }
}

function writeConfirmed(work: string, n: number): void {
  const tmp = join(work, `${STATE}.tmp`);
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, JSON.stringify({ confirmed: n }));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, join(work, STATE));
  const dfd = openSync(work, 'r');
  try {
    fsyncSync(dfd);
  } finally {
    closeSync(dfd);
  }
}

/** How many of a ledger's `total` lines the remote has not been seen to take. */
export function unconfirmed(work: string, total: number): number {
  return Math.max(0, total - readConfirmed(work));
}

/** The byte offsets just after each newline of a ledger file. */
function lineEnds(buf: Buffer): number[] {
  const ends: number[] = [];
  for (let i = buf.indexOf(10); i !== -1; i = buf.indexOf(10, i + 1)) ends.push(i + 1);
  return ends;
}

function lineTime(buf: Buffer): number {
  const f = (JSON.parse(buf.toString('utf8')) as { line: unknown[] }).line;
  const t = f[8];
  if (typeof t !== 'number' || !Number.isSafeInteger(t) || t < 0) throw new Error('copy: a ledger line has no time');
  return t;
}

/**
 * Brings the local guard/ledger branch up to date with `file`, the ledger's bytes: one commit per ledger line not yet
 * on it, each holding ledger.jsonl up to that line, byte for byte. Fixed author, committer and date, so the same ledger
 * gives the same commits. Returns the line count, or 'diverged' when the branch tip is not a byte prefix of `file`.
 * With `add` false nothing is written: a ledger that does not read never lands on the branch.
 */
function updateLedgerBranch(c: CopyContext, ref: string, file: Buffer, add: boolean): number | 'diverged' {
  const run = c.run ?? gitGuard;
  const g = (args: string[], input?: Buffer | string) => run(c.guardRepo, args, { work: c.work, input }).trim();
  const ends = lineEnds(file);
  const total = ends.length;
  let tip = '';
  let have = 0;
  if (g(['for-each-ref', '--format=%(objectname)', ref]) !== '') {
    tip = g(['rev-parse', '--verify', ref]);
    const onBranch = Buffer.from(run(c.guardRepo, ['show', `${tip}:ledger.jsonl`], { work: c.work }), 'utf8');
    have = lineEnds(onBranch).length;
    const complete = have === 0 ? onBranch.length === 0 : onBranch.length === ends[have - 1];
    if (have > total || !complete || !file.subarray(0, onBranch.length).equals(onBranch)) return 'diverged';
  }
  if (!add) return total;
  const first = tip;
  for (let i = have; i < total; i++) {
    const start = i === 0 ? 0 : ends[i - 1]!;
    const time = Math.floor(lineTime(file.subarray(start, ends[i])) / 1000);
    const blob = g(['hash-object', '-w', '--stdin'], file.subarray(0, ends[i]));
    const tree = g(['mktree'], `100644 blob ${blob}\tledger.jsonl\n`);
    // The commit object is written by hand, which fixes author, committer and date without any environment.
    const body = `tree ${tree}\n${tip === '' ? '' : `parent ${tip}\n`}author ${AUTHOR} ${time} +0000\ncommitter ${AUTHOR} ${time} +0000\n\nledger ${i}\n`;
    tip = g(['hash-object', '-t', 'commit', '-w', '--stdin'], body);
  }
  if (tip !== first) g(['update-ref', ref, tip, ...(first === '' ? ['0'.repeat(40)] : [first])]);
  return total;
}

/**
 * Commits any new ledger lines to guard/ledger, then pushes main and guard/ledger together, fast-forward only, and only
 * when main is the commit the ledger ends at. The token comes from `tokenFn` and goes to git only through the
 * environment. A network failure never throws: it returns pushed false, and `behind` is the number of ledger lines not
 * yet confirmed on the remote.
 */
export async function pushSigned(c: CopyContext, tokenFn: () => Promise<string>): Promise<CopyResult> {
  const runAsync = c.runAsync ?? gitGuardAsync;
  mkdirSync(c.work, { recursive: true });
  const confirmed = readConfirmed(c.work);
  // One read: the branch and the comparison below speak of the same lines.
  const file = readFileSync(c.ledgerPath);
  const chain = chainOf(file.toString('utf8'));
  const total = updateLedgerBranch(c, c.target.ledgerRef, file, chain.ok);
  if (total === 'diverged') return { pushed: false, behind: Math.max(0, lineEnds(file).length - confirmed), error: 'ledger-branch-diverged' };
  const behind = Math.max(0, total - confirmed);
  // The guard main is read in the same synchronous step as the ledger snapshot above. main goes by the hash that was
  // compared, the ledger branch by its name: a line added in between would go along with it, and the next push mends that.
  // The pins allow no other mainRef than refs/heads/main.
  let main: string;
  try {
    const git = (args: string[]): string => (c.run ?? gitGuard)(c.guardRepo, args, { work: c.work });
    main = commitOfMain(git);
    // The rule reads only the object's type. This reads the commit whole, and git then holds it against its hash.
    git(['rev-parse', '--verify', `${main}^{commit}`]);
  } catch {
    return { pushed: false, behind, error: 'push-failed' };
  }
  // Only what the ledger's last landing names goes out: main anywhere else was never signed for.
  if (!chain.ok || chain.lines.length === 0 || headLine(chain.lines).new !== main) return { pushed: false, behind, error: 'main-not-head' };
  let token: string;
  try {
    token = await tokenFn();
  } catch {
    return { pushed: false, behind, error: 'token' };
  }
  try {
    await runAsync(
      c.guardRepo,
      ['-c', 'credential.helper=', 'push', '--atomic', '--porcelain', c.target.url, `${main}:${c.target.mainRef}`, `${c.target.ledgerRef}:${c.target.ledgerRef}`],
      {
        work: c.work,
        extraEnv: {
          GIT_CONFIG_COUNT: '2',
          GIT_CONFIG_KEY_0: `http.${c.target.url}.extraHeader`,
          // GitHub's git address takes the token as a password, for the user name x-access-token.
          GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
          GIT_CONFIG_KEY_1: 'http.followRedirects',
          GIT_CONFIG_VALUE_1: 'false',
        },
      },
    );
  } catch {
    return { pushed: false, behind, error: 'push-failed' };
  }
  writeConfirmed(c.work, total);
  return { pushed: true, behind: 0 };
}
