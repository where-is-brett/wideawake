import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { appJwt, cachedTokenFn, installationToken, pushSigned, type CopyContext, type FetchFn, type GitRunner, type GitRunnerAsync } from './copy.ts';
import { gitGuard, gitGuardAsync } from './git.ts';
import { appendLine, GENESIS_PREV, type LedgerLine } from './ledger.ts';
import { hashFields, testKeyPair } from './sign.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';

let server: Server | undefined;
afterEach(async () => {
  cleanTmp();
  if (server !== undefined) await new Promise((r) => server!.close(r));
  server = undefined;
});

const TOKEN = `ghs_${'a'.repeat(36)}`;
const IDENT = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.test' };
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('/usr/bin/git', args, { cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: cwd, DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...IDENT } }).trim();

const rsa = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64json = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

type Seen = { url?: string; headers?: Record<string, unknown>; method?: string; body?: string };
async function tokenServer(status: number, body: unknown): Promise<{ base: string; seen: Seen }> {
  const seen: Seen = {};
  server = createServer((req, res) => {
    seen.url = req.url;
    seen.headers = req.headers;
    seen.method = req.method;
    let got = '';
    req.on('data', (d) => (got += d));
    req.on('end', () => {
      seen.body = got;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, seen };
}
const okBody = (t: unknown = TOKEN) => ({ token: t, expires_at: '2030-01-01T00:00:00Z' });
const realFetch: FetchFn = (url, init) => fetch(url, init);
const MS = 1_765_000_000_000;

describe('the App JWT', () => {
  test('has the header and claims, and verifies with the public key', () => {
    const { privateKey, publicKey } = rsa();
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    const jwt = appJwt('12345', pem, 1_765_000_000_999);
    const [h, c, s] = jwt.split('.') as [string, string, string];
    expect(b64json(h)).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(b64json(c)).toEqual({ iat: 1_765_000_000 - 60, exp: 1_765_000_000 + 540, iss: '12345' });
    expect(verify('sha256', Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s, 'base64url'))).toBe(true);
  });
});

describe('the App JWT key', () => {
  test('a key that is not RSA is refused', () => {
    expect(() => appJwt('1', testKeyPair().privateKey, 1_765_000_000_000)).toThrow(/RSA/);
  });
});

describe('the installation token', () => {
  const jwt = 'a.b.c';
  test('is exchanged, with the right request', async () => {
    const { base, seen } = await tokenServer(201, okBody());
    const r = await installationToken(realFetch, base, jwt, '777', { allowLocal: true });
    expect(r.token).toBe(TOKEN);
    expect(r.expires).toBe(Date.parse('2030-01-01T00:00:00Z'));
    expect(seen.method).toBe('POST');
    expect(seen.url).toBe('/app/installations/777/access_tokens');
    expect(seen.headers?.authorization).toBe(`Bearer ${jwt}`);
    expect(seen.headers?.accept).toBe('application/vnd.github+json');
    expect(seen.headers?.['x-github-api-version']).toBe('2022-11-28');
    expect(seen.body).toBe('{"permissions":{"contents":"write"}}');
  });
  test('a server that never answers is refused within the timeout', async () => {
    server = createServer(() => undefined);
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const t0 = Date.now();
    await expect(installationToken(realFetch, base, jwt, '777', { allowLocal: true, timeoutMs: 200 })).rejects.toThrow();
    expect(Date.now() - t0).toBeLessThan(5000);
    server.closeAllConnections();
  });
  test('an oversized body is refused', async () => {
    const { base } = await tokenServer(201, JSON.stringify({ token: TOKEN, expires_at: '2030-01-01T00:00:00Z', pad: 'x'.repeat(9000) }));
    await expect(installationToken(realFetch, base, jwt, '777', { allowLocal: true })).rejects.toThrow(/too large/);
  });
  test('a 401 is refused', async () => {
    const { base } = await tokenServer(401, { message: 'Bad credentials' });
    await expect(installationToken(realFetch, base, jwt, '777', { allowLocal: true })).rejects.toThrow(/401/);
  });
  test('a malformed token is refused', async () => {
    for (const t of ['nope', 'ghs_short', `ghp_${'a'.repeat(36)}`, 7]) {
      const { base } = await tokenServer(201, okBody(t));
      await expect(installationToken(realFetch, base, jwt, '777', { allowLocal: true })).rejects.toThrow(/malformed/);
      await new Promise((r) => server!.close(r));
    }
    server = undefined;
  });
  test('a disallowed apiBase is refused', async () => {
    const never: FetchFn = () => Promise.reject(new Error('must not be called'));
    for (const base of ['https://evil.example', 'http://127.0.0.1:80/x', 'http://localhost:80', 'https://api.github.com/', 'http://127.0.0.1:1234']) {
      await expect(installationToken(never, base, jwt, '777')).rejects.toThrow(/apiBase/);
    }
    await expect(installationToken(never, 'http://127.0.0.1:1234', jwt, '777', { allowLocal: false })).rejects.toThrow(/apiBase/);
  });
  test('is cached until 5 minutes before it expires', async () => {
    const { privateKey } = rsa();
    let calls = 0;
    const f: FetchFn = async () => {
      calls++;
      return { status: 201, text: async () => JSON.stringify({ token: TOKEN, expires_at: new Date(10_000_000_000).toISOString() }) };
    };
    let t = 9_000_000_000;
    const fn = cachedTokenFn({ fetchFn: f, apiBase: 'https://api.github.com', appId: '1', installationId: '2', pem: privateKey, now: () => t });
    await fn();
    await fn();
    expect(calls).toBe(1);
    t = 10_000_000_000 - 299_000;
    await fn();
    expect(calls).toBe(2);
  });
});

type World = { dir: string; ctx: CopyContext; remote: string; ledger: string; key: KeyObject; main: string; add: (n?: number) => void };

function lastHash(path: string): string {
  const lines = readFileSync(path, 'utf8').trimEnd().split('\n');
  return hashFields(JSON.parse(lines[lines.length - 1]!).line as unknown[]);
}

function world(opts: { run?: GitRunner; runAsync?: GitRunnerAsync } = {}): World {
  const dir = makeTmp('copy');
  const s = join(dir, 'sessions');
  const g = join(dir, 'guard.git');
  const remote = join(dir, 'remote.git');
  const work = join(dir, 'work');
  for (const d of [s, work]) mkdirSync(d);
  git(s, 'init', '-q', '-b', 'main');
  writeFileSync(join(s, 'a.txt'), 'zero');
  git(s, 'add', 'a.txt');
  git(s, 'commit', '-q', '-m', 'zero');
  git(dir, 'init', '-q', '--bare', g);
  git(dir, 'init', '-q', '--bare', remote);
  git(g, 'fetch', '-q', s, 'main:refs/heads/main');
  const main = git(g, 'rev-parse', 'refs/heads/main');
  const key = testKeyPair().privateKey;
  const ledger = join(dir, 'ledger.jsonl');
  let seq = 0;
  let prev = GENESIS_PREV;
  const add = (n = 1) => {
    for (let i = 0; i < n; i++) {
      const l: LedgerLine = { seq, prev, project: 'acme-shop', kind: seq === 0 ? 'install' : 'landing', old: seq === 0 ? '' : main, new: main, ids: [], time: MS + seq };
      appendLine(ledger, key, l);
      prev = lastHash(ledger);
      seq++;
    }
  };
  const ctx: CopyContext = {
    target: { url: `file://${remote}`, mainRef: 'refs/heads/main', ledgerRef: 'refs/heads/guard/ledger', appId: '1', installationId: '2' },
    guardRepo: g,
    ledgerPath: ledger,
    work,
    run: opts.run,
    runAsync: opts.runAsync,
  };
  return { dir, ctx, remote, ledger, key, main, add };
}

const token = async () => TOKEN;
const remoteRef = (w: World, ref: string) => git(w.remote, 'rev-parse', '--verify', '-q', ref);
const lineCount = (w: World, rev: string) => git(w.remote, 'show', `${rev}:ledger.jsonl`).split('\n').length;
const unreachable = (w: World) => `file://${join(w.dir, 'does-not-exist.git')}`;

describe('pushSigned', () => {
  test('pushes the main it saw with the ledger snapshot, even if the guard main moves before the push', async () => {
    const w = world();
    w.add(1);
    const g = w.ctx.guardRepo;
    const other = git(g, 'commit-tree', `${w.main}^{tree}`, '-p', w.main, '-m', 'later');
    const tokenFn = async () => {
      git(g, 'update-ref', 'refs/heads/main', other);
      return TOKEN;
    };
    expect(await pushSigned(w.ctx, tokenFn)).toEqual({ pushed: true, behind: 0 });
    expect(remoteRef(w, 'refs/heads/main')).toBe(w.main);
  });

  test('moves main and guard/ledger on the remote', async () => {
    const w = world();
    w.add(2);
    expect(await pushSigned(w.ctx, token)).toEqual({ pushed: true, behind: 0 });
    expect(remoteRef(w, 'refs/heads/main')).toBe(w.main);
    expect(git(w.remote, 'show', 'refs/heads/guard/ledger:ledger.jsonl') + '\n').toBe(readFileSync(w.ledger, 'utf8'));
    expect(git(w.remote, 'rev-list', '--count', 'refs/heads/guard/ledger')).toBe('2');
  });

  test('a second landing adds exactly one ledger commit, and the same ledger gives the same commits', async () => {
    const w = world();
    w.add(1);
    await pushSigned(w.ctx, token);
    const first = remoteRef(w, 'refs/heads/guard/ledger');
    w.add(1);
    expect(await pushSigned(w.ctx, token)).toEqual({ pushed: true, behind: 0 });
    expect(git(w.remote, 'rev-list', '--count', 'refs/heads/guard/ledger')).toBe('2');
    expect(git(w.remote, 'rev-parse', 'refs/heads/guard/ledger~1')).toBe(first);
    expect(lineCount(w, 'refs/heads/guard/ledger')).toBe(2);
    expect(git(w.remote, 'log', '-1', '--format=%an <%ae> %cn <%ce> %at', 'refs/heads/guard/ledger')).toBe(`guard <guard@localhost> guard <guard@localhost> ${Math.floor((MS + 1) / 1000)}`);
    // A fresh guard repository holding the same ledger bytes makes the same commits.
    const w2 = world();
    writeFileSync(w2.ledger, readFileSync(w.ledger));
    await pushSigned(w2.ctx, token);
    expect(remoteRef(w2, 'refs/heads/guard/ledger')).toBe(remoteRef(w, 'refs/heads/guard/ledger'));
  });

  test('the token is only in the environment, never in the arguments', async () => {
    const calls: { args: string[]; extraEnv?: Record<string, string> }[] = [];
    const run: GitRunner = (repo, args, o) => {
      calls.push({ args, extraEnv: o.extraEnv });
      return gitGuard(repo, args, o);
    };
    const runAsync: GitRunnerAsync = (repo, args, o) => {
      calls.push({ args, extraEnv: o.extraEnv });
      return gitGuardAsync(repo, args, o);
    };
    const w = world({ run, runAsync });
    w.add(1);
    await pushSigned(w.ctx, token);
    expect(calls.length).toBeGreaterThan(3);
    for (const c of calls) expect(c.args.join(' ')).not.toContain(TOKEN);
    const push = calls.filter((c) => c.args.includes('push'));
    expect(push).toHaveLength(1);
    expect(push[0]!.args).toEqual(['-c', 'credential.helper=', 'push', '--atomic', '--porcelain', w.ctx.target.url, `${w.main}:refs/heads/main`, 'refs/heads/guard/ledger:refs/heads/guard/ledger']);
    expect(push[0]!.extraEnv).toEqual({
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: `http.${w.ctx.target.url}.extraHeader`,
      GIT_CONFIG_VALUE_0: `Authorization: Bearer ${TOKEN}`,
      GIT_CONFIG_KEY_1: 'http.followRedirects',
      GIT_CONFIG_VALUE_1: 'false',
    });
    expect(readFileSync(join(w.ctx.work, 'copy-state.json'), 'utf8')).not.toContain(TOKEN);
  });

  test('gitGuard refuses any other extra environment variable', () => {
    const w = world();
    expect(() => gitGuard(w.ctx.guardRepo, ['--version'], { work: w.ctx.work, extraEnv: { GIT_DIR: '/x' } })).toThrow(/not allowed/);
  });

  test('an unreachable target leaves behind at the unpushed lines, and the next good push brings it to 0', async () => {
    const w = world();
    w.add(3);
    const good = w.ctx.target;
    w.ctx.target = { ...good, url: unreachable(w) };
    expect(await pushSigned(w.ctx, token)).toEqual({ pushed: false, behind: 3, error: 'push-failed' });
    w.add(1);
    expect(await pushSigned(w.ctx, token)).toEqual({ pushed: false, behind: 4, error: 'push-failed' });
    w.ctx.target = good;
    expect(await pushSigned(w.ctx, token)).toEqual({ pushed: true, behind: 0 });
    expect(lineCount(w, 'refs/heads/guard/ledger')).toBe(4);
    w.add(1);
    w.ctx.target = { ...good, url: unreachable(w) };
    expect((await pushSigned(w.ctx, token)).behind).toBe(1);
  });

  test('a failing token function does not throw, and counts as behind', async () => {
    const w = world();
    w.add(1);
    expect(await pushSigned(w.ctx, () => Promise.reject(new Error('x')))).toEqual({ pushed: false, behind: 1, error: 'token' });
  });

  test('a remote main that has moved on is refused, with no force, and nothing moves', async () => {
    const w = world();
    w.add(1);
    await pushSigned(w.ctx, token);
    const other = join(w.dir, 'other');
    mkdirSync(other);
    git(other, 'init', '-q', '-b', 'main');
    writeFileSync(join(other, 'b.txt'), 'x');
    git(other, 'add', 'b.txt');
    git(other, 'commit', '-q', '-m', 'other');
    git(other, 'push', '-q', '--force', w.remote, 'main:refs/heads/main');
    const moved = remoteRef(w, 'refs/heads/main');
    const ledgerBefore = remoteRef(w, 'refs/heads/guard/ledger');
    w.add(1);
    expect(await pushSigned(w.ctx, token)).toEqual({ pushed: false, behind: 1, error: 'push-failed' });
    expect(remoteRef(w, 'refs/heads/main')).toBe(moved);
    expect(remoteRef(w, 'refs/heads/guard/ledger')).toBe(ledgerBefore);
  });

  test('a ledger branch that is not a prefix of the ledger file gives the distinct error and pushes nothing', async () => {
    const w = world();
    w.add(2);
    await pushSigned(w.ctx, token);
    const g = w.ctx.guardRepo;
    const blob = execFileSync('/usr/bin/git', [`--git-dir=${g}`, 'hash-object', '-w', '--stdin'], { input: 'something else\n', encoding: 'utf8' }).trim();
    const tree = execFileSync('/usr/bin/git', [`--git-dir=${g}`, 'mktree'], { input: `100644 blob ${blob}\tledger.jsonl\n`, encoding: 'utf8' }).trim();
    const c = execFileSync('/usr/bin/git', [`--git-dir=${g}`, 'commit-tree', tree, '-m', 'x'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', ...IDENT } }).trim();
    git(g, 'update-ref', 'refs/heads/guard/ledger', c);
    const before = remoteRef(w, 'refs/heads/guard/ledger');
    w.add(1);
    expect(await pushSigned(w.ctx, token)).toEqual({ pushed: false, behind: 1, error: 'ledger-branch-diverged' });
    expect(remoteRef(w, 'refs/heads/guard/ledger')).toBe(before);
    expect(git(g, 'rev-parse', 'refs/heads/guard/ledger')).toBe(c);
  });
});
