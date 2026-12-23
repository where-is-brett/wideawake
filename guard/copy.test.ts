import { execFileSync } from 'node:child_process';
import { createPublicKey, generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { appJwt, cachedTokenFn, installationToken, pushSigned, type CopyContext, type FetchFn, type GitRunner, type GitRunnerAsync } from './copy.ts';
import { gitGuard, gitGuardAsync } from './git.ts';
import { appendLine, GENESIS_PREV, type LedgerLine } from './ledger.ts';
import { fingerprint, hashFields, testKeyPair } from './sign.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';
import { DEV_TOOLS } from '../core/scripts/test/dev-tools.mjs';

let server: Server | undefined;
afterEach(async () => {
  cleanTmp();
  if (server !== undefined) await new Promise((r) => server!.close(r));
  server = undefined;
});

const TOKEN = `ghs_${'a'.repeat(36)}`;
const IDENT = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.test' };
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('/usr/bin/git', args, { cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: cwd, ...DEV_TOOLS, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...IDENT } }).trim();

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
  // Both of GitHub's forms, made up and built from parts: the short opaque one, and ghs_APPID_JWT.
  const part = (n: number) => 'aB3-_x'.repeat(Math.ceil(n / 6)).slice(0, n);
  const stateless = (n: number) => `ghs_12345_${part(40)}.${part(n - 10 - 40 - 2 - 86)}.${part(86)}`;
  const answer = (token: string): FetchFn => async () => ({ status: 201, text: async () => JSON.stringify(okBody(token)) });
  const ask = (token: string) => installationToken(answer(token), 'https://api.github.com', jwt, '777');
  test.each([
    ['the short opaque form', `ghs_${'a1B2'.repeat(9)}`],
    ['the ghs_APPID_JWT form, at about 520 characters', stateless(520)],
    ['the longest one taken, 2048 characters', stateless(2048)],
  ])('%s is taken, unchanged', async (_name, token) => {
    expect((await ask(token)).token).toBe(token);
  });
  test('the ghs_APPID_JWT form reaches git whole, as one header', async () => {
    const w = world();
    w.add();
    let env: Record<string, string> | undefined;
    const runAsync: GitRunnerAsync = async (_repo, _args, opts) => {
      env = opts.extraEnv;
      return '';
    };
    const token = stateless(520);
    await pushSigned({ ...w.ctx, runAsync }, async () => (await ask(token)).token);
    expect(env?.GIT_CONFIG_VALUE_0).toBe(`Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`);
  });
  test.each([
    ['one character more than the longest', stateless(2049)],
    ['one character less than the shortest', `ghs_${'a'.repeat(35)}`],
    ['another prefix', stateless(520).replace('ghs_', 'ghu_')],
    ['something before the prefix', `x${stateless(520)}`],
  ])('%s is refused as malformed', async (_name, token) => {
    await expect(ask(token)).rejects.toThrow(/malformed/);
  });
  // Everything outside letters, digits, '.', '-' and '_' in the first 256 characters, and four
  // beyond them: two line ends, the byte order mark and a fullwidth full stop.
  test('no character that could end a line, a header or a shell word is taken, inside the token or after it', async () => {
    const others = [...Array.from({ length: 256 }, (_, i) => String.fromCharCode(i)).filter((c) => !/[A-Za-z0-9._-]/.test(c)), '\u2028', '\u2029', '\ufeff', '\uff0e'];
    expect(others).toHaveLength(256 - 65 + 4);
    const good = stateless(520);
    for (const c of others) {
      for (const token of [`${good}${c}`, `${good.slice(0, 100)}${c}${good.slice(100)}`]) {
        await expect(ask(token), `U+${c.charCodeAt(0).toString(16)}`).rejects.toThrow(/malformed/);
      }
    }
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

type World = { dir: string; ctx: CopyContext; remote: string; ledger: string; key: KeyObject; main: string; add: (n?: number, to?: string) => void };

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
  git(s, 'config', 'gc.auto', '0');
  git(s, 'config', 'maintenance.auto', 'false');
  writeFileSync(join(s, 'a.txt'), 'zero');
  git(s, 'add', 'a.txt');
  git(s, 'commit', '-q', '-m', 'zero');
  git(dir, 'init', '-q', '--bare', g);
  git(g, 'config', 'gc.auto', '0');
  git(g, 'config', 'maintenance.auto', 'false');
  git(dir, 'init', '-q', '--bare', remote);
  git(remote, 'config', 'gc.auto', '0');
  git(remote, 'config', 'maintenance.auto', 'false');
  git(g, 'fetch', '-q', s, 'main:refs/heads/main');
  const main = git(g, 'rev-parse', 'refs/heads/main');
  const key = testKeyPair().privateKey;
  const ledger = join(dir, 'ledger.jsonl');
  let seq = 0;
  let prev = GENESIS_PREV;
  const add = (n = 1, to = main) => {
    for (let i = 0; i < n; i++) {
      const l: LedgerLine = { seq, prev, project: 'acme-shop', kind: seq === 0 ? 'install' : 'landing', old: seq === 0 ? '' : main, new: to, ids: [], time: MS + seq };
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
// Both forms the token takes on its way to git: as GitHub gives it, and encoded with its user name (looked for without the
// padding). A leak of either would let someone push.
const FORMS = [TOKEN, Buffer.from(`x-access-token:${TOKEN}`).toString('base64').replace(/=+$/, '')];
const holdsToken = (s: string): boolean => FORMS.some((f) => s.includes(f));
/** Every file under `dir`, as bytes read one to one. */
const filesUnder = (dir: string): [string, string][] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .map((f) => [f, readFileSync(f, 'latin1')]);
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
    git(w2.ctx.guardRepo, 'fetch', '-q', w.ctx.guardRepo, '+refs/heads/main:refs/heads/main');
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
    for (const c of calls) expect(holdsToken(c.args.join(' '))).toBe(false);
    const push = calls.filter((c) => c.args.includes('push'));
    expect(push).toHaveLength(1);
    expect(push[0]!.args).toEqual(['-c', 'credential.helper=', 'push', '--atomic', '--porcelain', w.ctx.target.url, `${w.main}:refs/heads/main`, 'refs/heads/guard/ledger:refs/heads/guard/ledger']);
    expect(push[0]!.extraEnv).toEqual({
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: `http.${w.ctx.target.url}.extraHeader`,
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`,
      GIT_CONFIG_KEY_1: 'http.followRedirects',
      GIT_CONFIG_VALUE_1: 'false',
    });
    expect(readFileSync(join(w.ctx.work, 'copy-state.json'), 'utf8')).not.toContain(TOKEN);
    expect(holdsToken(readFileSync(join(w.ctx.work, 'copy-state.json'), 'utf8'))).toBe(false);
  });

  test.each(['taken', 'refused'])('a push that is %s leaves the token in no file as written and in no answer, plain or encoded', async (end) => {
    let header = '';
    const runAsync: GitRunnerAsync = (repo, args, o) => {
      header = o.extraEnv?.GIT_CONFIG_VALUE_0 ?? '';
      // The worst a refusal could do: an error that repeats the header.
      return end === 'taken' ? gitGuardAsync(repo, args, o) : Promise.reject(new Error(`fatal: ${header}`));
    };
    const w = world({ runAsync });
    w.add(1);
    const r = await pushSigned(w.ctx, token);
    expect(r).toEqual(end === 'taken' ? { pushed: true, behind: 0 } : { pushed: false, behind: 1, error: 'push-failed' });
    // The check bites: the header that went to git does hold it.
    expect(holdsToken(header)).toBe(true);
    const files = filesUnder(w.dir);
    expect(files.length).toBeGreaterThan(5);
    expect(files.filter(([, bytes]) => holdsToken(bytes)).map(([f]) => f)).toEqual([]);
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
    git(other, 'config', 'gc.auto', '0');
    git(other, 'config', 'maintenance.auto', 'false');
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

// A guard repository bent from inside. Only the guard's own user can write it; the copy must still not carry another commit.
describe('pushSigned takes main by its exact name', () => {
  /** A commit with main's files: a child of `parent`, or of nothing. */
  const made = (g: string, tree: string, parent: string | null, text: string) => git(g, 'commit-tree', `${tree}^{tree}`, ...(parent === null ? [] : ['-p', parent]), '-m', text);
  const NOT_PUSHED = { pushed: false, behind: 1, error: 'push-failed' };
  const nothingThere = (w: World) => expect(git(w.remote, 'for-each-ref')).toBe('');
  const asked = () => {
    let n = 0;
    return { token: async () => { n += 1; return TOKEN; }, times: () => n };
  };

  test('main gone and a tag named refs/heads/main: nothing is pushed, and no token is asked for', async () => {
    const w = world();
    w.add(1);
    const g = w.ctx.guardRepo;
    git(g, 'update-ref', 'refs/tags/refs/heads/main', made(g, w.main, w.main, 'other'));
    git(g, 'update-ref', '-d', 'refs/heads/main');
    const a = asked();
    expect(await pushSigned(w.ctx, a.token)).toEqual(NOT_PUSHED);
    expect(a.times()).toBe(0);
    nothingThere(w);
  });

  test('main a symbolic ref to another branch: nothing is pushed', async () => {
    const w = world();
    w.add(1);
    const g = w.ctx.guardRepo;
    git(g, 'update-ref', 'refs/heads/other', made(g, w.main, w.main, 'other'));
    git(g, 'symbolic-ref', 'refs/heads/main', 'refs/heads/other');
    expect(await pushSigned(w.ctx, token)).toEqual(NOT_PUSHED);
    nothingThere(w);
  });

  test('a branch Main beside a packed main: nothing is pushed', async () => {
    const w = world();
    w.add(1);
    const g = w.ctx.guardRepo;
    git(g, 'pack-refs', '--all');
    git(g, 'update-ref', 'refs/heads/Main', made(g, w.main, w.main, 'other'));
    expect(await pushSigned(w.ctx, token)).toEqual(NOT_PUSHED);
    nothingThere(w);
  });

  test('a forged commit at main, whose true form the remote has already: nothing is pushed', async () => {
    const w = world();
    w.add(1);
    await pushSigned(w.ctx, token);
    const g = w.ctx.guardRepo;
    // `side` is not a step forward from the remote's main; its loose object is given the content of one that is.
    const side = made(g, w.main, null, 'side');
    const forward = made(g, w.main, w.main, 'forward');
    git(g, 'push', '-q', w.remote, `${side}:refs/heads/side`);
    git(g, 'update-ref', 'refs/heads/main', side);
    const at = (id: string) => join(g, 'objects', id.slice(0, 2), id.slice(2));
    const content = readFileSync(at(forward));
    rmSync(at(side));
    writeFileSync(at(side), content);
    w.add(1);
    expect(await pushSigned(w.ctx, token)).toEqual(NOT_PUSHED);
    expect(remoteRef(w, 'refs/heads/main')).toBe(w.main);
  });

  test('a grafts file cannot make another history pass as a step forward', async () => {
    const w = world();
    w.add(1);
    await pushSigned(w.ctx, token);
    const g = w.ctx.guardRepo;
    const alone = made(g, w.main, null, 'alone');
    git(g, 'update-ref', 'refs/heads/main', alone);
    mkdirSync(join(g, 'info'), { recursive: true });
    writeFileSync(join(g, 'info', 'grafts'), `${alone} ${w.main}\n`);
    // The bend holds for a plain git.
    expect(git(g, 'merge-base', w.main, alone)).toBe(w.main);
    w.add(1, alone);
    expect(await pushSigned(w.ctx, token)).toEqual(NOT_PUSHED);
    expect(remoteRef(w, 'refs/heads/main')).toBe(w.main);
  });

  test('a changed commit-graph cannot make another line of work pass as a step forward', async () => {
    const w = world();
    const g = w.ctx.guardRepo;
    const first = made(g, w.main, w.main, 'first');
    const side = made(g, w.main, w.main, 'side');
    git(g, 'update-ref', 'refs/heads/main', first);
    w.add(1, first);
    await pushSigned(w.ctx, token);
    expect(remoteRef(w, 'refs/heads/main')).toBe(first);
    // Before 2.54 git reads the commit it is given from the object itself, and only those behind it from this file.
    const tip = made(g, w.main, side, 'tip');
    git(g, 'update-ref', 'refs/heads/side', tip);
    git(g, 'commit-graph', 'write', '--reachable');
    git(g, 'update-ref', 'refs/heads/main', tip);
    giveParent(join(g, 'objects', 'info', 'commit-graph'), side, first);
    // The bend holds for a plain git.
    expect(git(g, 'merge-base', first, tip)).toBe(first);
    w.add(1, tip);
    expect(await pushSigned(w.ctx, token)).toEqual(NOT_PUSHED);
    expect(remoteRef(w, 'refs/heads/main')).toBe(first);
  });
});

describe('pushSigned sends main only when the ledger ends at it', () => {
  const asked = () => {
    let n = 0;
    return { token: async () => { n += 1; return TOKEN; }, times: () => n };
  };
  const remoteRefs = (w: World) => git(w.remote, 'for-each-ref', '--format=%(objectname) %(refname)');
  /** A commit with main's files, on top of `parent`. */
  const child = (w: World, text: string, parent = w.main) => git(w.ctx.guardRepo, 'commit-tree', `${parent}^{tree}`, '-p', parent, '-m', text);
  const moveMain = (w: World, to: string) => git(w.ctx.guardRepo, 'update-ref', 'refs/heads/main', to);

  /** A world whose line 0 is on the remote already, so that both remote refs can be seen to stay. */
  async function started(): Promise<World> {
    const w = world();
    w.add(1);
    expect(await pushSigned(w.ctx, token)).toEqual({ pushed: true, behind: 0 });
    expect(remoteRefs(w).split('\n')).toHaveLength(2);
    return w;
  }

  /** The push is refused for main not being the ledger's head, before a token is asked for. */
  async function held(w: World, behind: number): Promise<void> {
    const before = remoteRefs(w);
    const a = asked();
    expect(await pushSigned(w.ctx, a.token)).toEqual({ pushed: false, behind, error: 'main-not-head' });
    expect(a.times()).toBe(0);
    expect(remoteRefs(w)).toBe(before);
  }

  /** Appends a key line, whose `new` is a fingerprint and no commit. */
  function addKeyLine(w: World): void {
    const seq = readFileSync(w.ledger, 'utf8').trimEnd().split('\n').length;
    appendLine(w.ledger, w.key, {
      seq,
      prev: lastHash(w.ledger),
      project: 'acme-shop',
      kind: 'key',
      old: fingerprint(createPublicKey(w.key)),
      new: fingerprint(testKeyPair().publicKey),
      ids: [],
      time: MS + 100,
    });
  }

  test('main one commit ahead of the head: nothing is pushed', async () => {
    const w = await started();
    moveMain(w, child(w, 'ahead'));
    await held(w, 0);
  });

  test('main one commit behind the head: nothing is pushed', async () => {
    const w = await started();
    w.add(1, child(w, 'next'));
    await held(w, 1);
  });

  test('main on a side commit: nothing is pushed', async () => {
    const w = await started();
    w.add(1, child(w, 'next'));
    moveMain(w, child(w, 'side'));
    await held(w, 1);
  });

  test('line 0 alone is pushed, with main and guard/ledger', async () => {
    const w = world();
    w.add(1);
    const a = asked();
    expect(await pushSigned(w.ctx, a.token)).toEqual({ pushed: true, behind: 0 });
    expect(a.times()).toBe(1);
    expect(remoteRef(w, 'refs/heads/main')).toBe(w.main);
    expect(git(w.remote, 'show', 'refs/heads/guard/ledger:ledger.jsonl') + '\n').toBe(readFileSync(w.ledger, 'utf8'));
  });

  test('a key line last: main at the line before it is pushed', async () => {
    const w = await started();
    const next = child(w, 'next');
    w.add(1, next);
    moveMain(w, next);
    addKeyLine(w);
    expect(await pushSigned(w.ctx, token)).toEqual({ pushed: true, behind: 0 });
    expect(remoteRef(w, 'refs/heads/main')).toBe(next);
    expect(lineCount(w, 'refs/heads/guard/ledger')).toBe(3);
  });

  test('a key line last: main not at the line before it is not pushed', async () => {
    const w = await started();
    w.add(1, child(w, 'next'));
    addKeyLine(w);
    await held(w, 2);
  });

  test('an empty ledger pushes nothing', async () => {
    const w = world();
    writeFileSync(w.ledger, '');
    await held(w, 0);
    expect(remoteRefs(w)).toBe('');
  });

  test('a missing ledger throws, and no token is asked for', async () => {
    const w = world();
    const a = asked();
    await expect(pushSigned(w.ctx, a.token)).rejects.toThrow(/ENOENT/);
    expect(a.times()).toBe(0);
    expect(remoteRefs(w)).toBe('');
  });

  test('a last line that does not follow the chain: nothing is pushed, though main is at its commit', async () => {
    const w = await started();
    const next = child(w, 'next');
    w.add(1, next);
    moveMain(w, next);
    const [first, second] = readFileSync(w.ledger, 'utf8').trimEnd().split('\n') as [string, string];
    const { line, sig } = JSON.parse(second) as { line: unknown[]; sig: string };
    line[2] = 'f'.repeat(64);
    writeFileSync(w.ledger, `${first}\n${JSON.stringify({ line, sig })}\n`);
    await held(w, 1);
  });

  test('a torn last line: nothing is pushed, though main is at the last whole line', async () => {
    const w = await started();
    w.add(1, child(w, 'next'));
    writeFileSync(w.ledger, readFileSync(w.ledger, 'utf8').slice(0, -5));
    await held(w, 0);
  });

  test.each([
    ['that does not follow the chain', (text: string) => text.replace(/"[0-9a-f]{64}","acme-shop"(?![^]*acme-shop)/, `"${'f'.repeat(64)}","acme-shop"`)],
    ['that is torn, after a whole line the branch does not have', (text: string) => text.slice(0, -5)],
  ])('a last line %s never lands on the local guard/ledger branch', async (_name, bend) => {
    const w = await started();
    const local = () => git(w.ctx.guardRepo, 'rev-parse', 'refs/heads/guard/ledger');
    const before = local();
    w.add(2, child(w, 'next'));
    const text = readFileSync(w.ledger, 'utf8');
    expect(bend(text)).not.toBe(text);
    writeFileSync(w.ledger, bend(text));
    await held(w, bend(text).split('\n').length - 2);
    expect(local()).toBe(before);
  });

  test('a landing while the token is fetched: the pair sent is the pair that was compared', async () => {
    const w = await started();
    const next = child(w, 'next');
    const tokenFn = async () => {
      w.add(1, next);
      moveMain(w, next);
      return TOKEN;
    };
    expect(await pushSigned(w.ctx, tokenFn)).toEqual({ pushed: true, behind: 0 });
    const sent = git(w.remote, 'show', 'refs/heads/guard/ledger:ledger.jsonl').split('\n');
    expect(sent).toHaveLength(1);
    expect((JSON.parse(sent[0]!) as { line: unknown[] }).line[6]).toBe(remoteRef(w, 'refs/heads/main'));
  });
});

/** Rewrites a commit-graph file so that `child` has the first parent `parent`. */
function giveParent(path: string, child: string, parent: string): void {
  const b = readFileSync(path);
  const chunks = Array.from({ length: b[6]! + 1 }, (_, i) => ({ name: b.toString('latin1', 8 + i * 12, 12 + i * 12), at: Number(b.readBigUInt64BE(12 + i * 12)) }));
  const ids = chunks.findIndex((c) => c.name === 'OIDL');
  const from = chunks[ids]!.at;
  const names = Array.from({ length: (chunks[ids + 1]!.at - from) / 20 }, (_, i) => b.toString('hex', from + i * 20, from + (i + 1) * 20));
  b.writeUInt32BE(names.indexOf(parent), chunks.find((c) => c.name === 'CDAT')!.at + names.indexOf(child) * 36 + 20);
  rmSync(path);
  writeFileSync(path, b);
}
