// The command line's restore and recover, and a daemon that keeps working across key changes and restarts.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { type KeyObject } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { main, type CliDeps } from './cli.ts';
import { pushSigned } from './copy.ts';
import { appendLine, GENESIS_PREV, headOf, readChain, type LedgerLine } from './ledger.ts';
import { loadPins } from './pins.ts';
import { fingerprint, testKeyPair, verifyBytes } from './sign.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';
import { DEV_TOOLS } from '../core/scripts/test/dev-tools.mjs';

// What only a terminal can show is driven through /usr/bin/expect. Where no terminal can be had, as in a sandbox, those
// rows are skipped by name; on GitHub they must run.
const EXPECT = '/usr/bin/expect';
const probe = spawnSync(EXPECT, ['-c', 'spawn -noecho /bin/stty -g; expect eof; exit [lindex [wait] 3]'], { encoding: 'utf8', timeout: 20_000 });
const HAS_TERMINAL = probe.status === 0 && /^[0-9a-z=:]+\s*$/.test(probe.stdout ?? '');
const NO_TERMINAL = `no terminal can be had: ${probe.error?.message ?? `exit ${probe.status}`}: ${probe.stdout ?? ''} ${probe.stderr ?? ''}`.replace(/[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, 200);
const SKIPPED = HAS_TERMINAL ? '' : ` (skipped: ${NO_TERMINAL})`;
const MUST_RUN = process.env.GITHUB_ACTIONS === 'true';
if (!HAS_TERMINAL) process.stderr.write(`the rows of recover at a terminal are skipped: ${NO_TERMINAL}\n`);

/** The process groups a row has started; each is ended after the row, also when it failed. */
const groups = new Set<number>();
function startGroup(file: string, args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], detached: true, env });
  if (child.pid !== undefined) groups.add(child.pid);
  return child;
}
afterEach(() => {
  for (const pid of groups) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // Nothing of it is left.
    }
  }
  groups.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const startCwd = process.cwd();
const running: { ac: AbortController; done: Promise<unknown> }[] = [];
afterEach(async () => {
  for (const r of running.splice(0)) {
    r.ac.abort();
    await r.done.catch(() => undefined);
  }
  process.chdir(startCwd);
  cleanTmp();
});

const IDENT = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.test' };
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('/usr/bin/git', args, {
    cwd,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: cwd, ...DEV_TOOLS, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...IDENT },
  }).trim();
const pemOf = (k: KeyObject) => k.export({ type: 'spki', format: 'pem' }) as string;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Keys = ReturnType<typeof testKeyPair>;
type World = { root: string; s: string; g: string; inbox: string; outbox: string; ledger: string; pinsDir: string; k1: Keys; c0: string };

/** The test-root layout of cli.ts, with the install key k1 and a ledger of one install line at c0. */
function world(): World {
  const root = realpathSync(makeTmp('cli'));
  const [s, g, gh, inbox, outbox, work, pinsDir] = ['sessions', 'guard.git', 'github.git', 'inbox', 'outbox', 'work', 'pins'].map((n) => join(root, n)) as [string, string, string, string, string, string, string];
  for (const d of [s, inbox, outbox, work, pinsDir]) mkdirSync(d);
  git(s, 'init', '-q', '-b', 'main');
  git(s, 'config', 'gc.auto', '0');
  git(s, 'config', 'maintenance.auto', 'false');
  writeFileSync(join(s, 'a.txt'), 'zero');
  git(s, 'add', 'a.txt');
  git(s, 'commit', '-q', '-m', 'zero');
  const c0 = git(s, 'rev-parse', 'HEAD');
  git(root, 'init', '-q', '--bare', g);
  git(g, 'config', 'gc.auto', '0');
  git(g, 'config', 'maintenance.auto', 'false');
  git(root, 'init', '-q', '--bare', gh);
  git(gh, 'config', 'gc.auto', '0');
  git(gh, 'config', 'maintenance.auto', 'false');
  git(g, 'fetch', '-q', s, 'main:refs/heads/main');
  const k1 = testKeyPair();
  const ledger = join(root, 'ledger.jsonl');
  appendLine(ledger, k1.privateKey, { seq: 0, prev: GENESIS_PREV, project: 'acme-shop', kind: 'install', old: '', new: c0, ids: [], time: 1000 });
  let section = '';
  const baseline: string[] = [];
  for (const l of readFileSync(join(s, '.git', 'config'), 'utf8').split('\n').map((x) => x.trim())) {
    const h = /^\[(\w+)\]$/.exec(l);
    if (h !== null) section = h[1]!.toLowerCase();
    else if (l !== '') baseline.push(`${section}\t${l}`);
  }
  const r = statSync(s);
  const gd = statSync(join(s, '.git'));
  const ib = statSync(inbox);
  writeFileSync(
    join(pinsDir, 'pins.json'),
    JSON.stringify({
      project: 'acme-shop',
      repo: s,
      repoDev: r.dev,
      repoIno: r.ino,
      gitDev: gd.dev,
      gitIno: gd.ino,
      inbox,
      inboxDev: ib.dev,
      inboxIno: ib.ino,
      outbox,
      work,
      target: { url: `file://${gh}`, mainRef: 'refs/heads/main', ledgerRef: 'refs/heads/guard/ledger', appId: '1', installationId: '2' },
      configBaseline: baseline,
    }),
  );
  writeFileSync(join(pinsDir, 'guard-pub.pem'), pemOf(k1.publicKey));
  setKey(root, k1);
  return { root, s, g, inbox, outbox, ledger, pinsDir, k1, c0 };
}

const setKey = (root: string, k: Keys) => writeFileSync(join(root, 'guard-key.pem'), k.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
const pin = (w: World, n: number, k: Keys) => writeFileSync(join(w.pinsDir, `guard-pub-${n}.pem`), pemOf(k.publicKey));
const pinned = (w: World) => loadPins(w.pinsDir, { strict: false }).guardPubs;
const lines = (path: string, pubs: KeyObject[]): LedgerLine[] => {
  const c = readChain(path, pubs);
  if (!c.ok) throw new Error(c.why);
  return c.lines;
};

/** Appends a key line from the key in force `from` to `to`, signed by `signer`. */
function keyLine(w: World, from: Keys, to: Keys, signer: Keys, pubs: KeyObject[]): void {
  const ls = lines(w.ledger, pubs);
  const last = ls[ls.length - 1]!;
  appendLine(
    w.ledger,
    signer.privateKey,
    { seq: ls.length, prev: headOf(ls), project: 'acme-shop', kind: 'key', old: fingerprint(from.publicKey), new: fingerprint(to.publicKey), ids: [], time: last.time + 1 },
    { inForce: fingerprint(from.publicKey) },
  );
}

/** A request and its bundle in the inbox for a commit on top of `old`. */
function ask(w: World, old: string, tag: string): string {
  git(w.s, 'checkout', '-q', '-B', 'work', old);
  writeFileSync(join(w.s, `${tag}.txt`), tag);
  git(w.s, 'add', `${tag}.txt`);
  git(w.s, 'commit', '-q', '-m', tag);
  const nw = git(w.s, 'rev-parse', 'HEAD');
  git(w.s, 'checkout', '-q', 'main');
  git(w.s, 'bundle', 'create', join(w.inbox, `${tag}.bundle`), 'work', `^${old}`);
  writeFileSync(join(w.inbox, `${tag}.json`), JSON.stringify({ kind: 'landing', old, new: nw }));
  return nw;
}

/** Starts the daemon from the test root, waits for `path` to appear, stops it, and returns the logs. */
async function runUntil(w: World, path: string): Promise<string[]> {
  const ac = new AbortController();
  const logs: string[] = [];
  const done = main(['run', '--test-root', w.root], { signal: ac.signal, tickMs: 100, log: (l) => logs.push(l), now: () => Date.now() });
  running.push({ ac, done });
  for (let i = 0; i < 200 && !existsSync(path); i++) await sleep(50);
  ac.abort();
  expect(await done).toBe(0);
  return logs.filter((l) => !/watch/.test(l));
}

function signedBy(path: string, k: KeyObject): boolean {
  const f = JSON.parse(readFileSync(path, 'utf8')) as { line: unknown[]; sig: string };
  return verifyBytes(k, f.line, f.sig);
}

describe('the daemon reads every pinned key', () => {
  test('a second key change, made by recovery, keeps working after a daemon restart', async () => {
    const w = world();
    const k2 = testKeyPair();
    const k3 = testKeyPair();
    pin(w, 2, k2);
    pin(w, 3, k3);
    keyLine(w, w.k1, k2, w.k1, pinned(w));
    setKey(w.root, k2);
    const c1 = ask(w, w.c0, 'r1');
    expect(await runUntil(w, join(w.outbox, `signed-${c1}.json`))).toEqual([]);
    expect(signedBy(join(w.outbox, `signed-${c1}.json`), k2.publicKey)).toBe(true);
    git(w.s, 'update-ref', 'refs/heads/main', c1);
    // k2 is lost; k3 takes over by a line it signs itself, and the daemon restarts with it
    keyLine(w, k2, k3, k3, pinned(w));
    setKey(w.root, k3);
    const c2 = ask(w, c1, 'r2');
    expect(await runUntil(w, join(w.outbox, `signed-${c2}.json`))).toEqual([]);
    expect(signedBy(join(w.outbox, `signed-${c2}.json`), k3.publicKey)).toBe(true);
    git(w.s, 'update-ref', 'refs/heads/main', c2);
    // and once more, to prove the restart reads the whole chain again
    const c3 = ask(w, c2, 'r3');
    expect(await runUntil(w, join(w.outbox, `signed-${c3}.json`))).toEqual([]);
    expect(lines(w.ledger, pinned(w)).map((l) => l.kind)).toEqual(['install', 'key', 'landing', 'key', 'landing', 'landing']);
  });

  test('a key that is not pinned does not start', async () => {
    const w = world();
    setKey(w.root, testKeyPair());
    const logs: string[] = [];
    expect(await main(['run', '--test-root', w.root], { log: (l) => logs.push(l) })).toBe(1);
    expect(logs.join('\n')).toMatch(/not one of the public keys/);
  });
});

describe('started as a program', () => {
  // minor M8: started through a path with a link in it, the program used to exit 0 and do nothing
  test('through a link, it still runs: bad usage exits 2, not 0', () => {
    const dir = makeTmp('cli-link');
    const link = join(dir, 'guard');
    symlinkSync(import.meta.dirname, link);
    const r = spawnSync(process.execPath, [join(link, 'cli.ts')], { cwd: dir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', TMPDIR: dir } });
    expect(r.status, r.stderr).toBe(2);
    expect(r.stderr).toMatch(/usage/);
  });
});

describe('guard restore', () => {
  const lax: CliDeps = { pinsStrict: false };

  test('puts main back, prints one line, and exits 0', async () => {
    const w = world();
    copyFileSync(w.ledger, join(w.outbox, 'ledger.jsonl'));
    writeFileSync(join(w.s, 'hand.txt'), 'x');
    git(w.s, 'add', 'hand.txt');
    git(w.s, 'commit', '-q', '-m', 'by hand');
    const out: string[] = [];
    expect(await main(['restore', '--pins', w.pinsDir], { ...lax, out: (l) => out.push(l), log: (l) => out.push(l) })).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^restored: main is back at the signed head; the stray commits are on stray\/\d{8}-[0-9a-f]{7}$/);
    expect(git(w.s, 'rev-parse', 'refs/heads/main')).toBe(w.c0);
    expect(readdirSync(w.inbox).filter((n) => n.endsWith('.notice'))).toHaveLength(1);
  });

  test('a refusal prints one line and exits 1', async () => {
    const w = world();
    copyFileSync(w.ledger, join(w.outbox, 'ledger.jsonl'));
    writeFileSync(join(w.s, 'hand.txt'), 'x');
    git(w.s, 'add', 'hand.txt');
    git(w.s, 'commit', '-q', '-m', 'by hand');
    writeFileSync(join(w.s, 'a.txt'), 'edited');
    const out: string[] = [];
    expect(await main(['restore', '--pins', w.pinsDir], { ...lax, out: (l) => out.push(l), log: (l) => out.push(l) })).toBe(1);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^refused: .*dirty/);
  });

  /** main packed at the head, and a hand commit on a second name of it, which is checked out. */
  function secondName(): { w: World; stray: string } {
    const w = world();
    copyFileSync(w.ledger, join(w.outbox, 'ledger.jsonl'));
    git(w.s, 'pack-refs', '--all');
    git(w.s, 'checkout', '-q', '-b', 'Main');
    writeFileSync(join(w.s, 'hand.txt'), 'x');
    git(w.s, 'add', 'hand.txt');
    git(w.s, 'commit', '-q', '-m', 'by hand');
    return { w, stray: `stray/20261223-${git(w.s, 'rev-parse', 'HEAD').slice(0, 7)}` };
  }
  const onThatDay = () => Date.UTC(2026, 11, 23, 12, 0, 0);

  test('a second name kept on a stray branch is told on a line of its own', async () => {
    const { w, stray } = secondName();
    const out: string[] = [];
    expect(await main(['restore', '--pins', w.pinsDir], { ...lax, now: onThatDay, out: (l) => out.push(l), log: (l) => out.push(l) })).toBe(0);
    expect(out.join('\n').split('\n')).toEqual(['restored: main is back at the signed head', 'HEAD was set back to main', `the branch Main was moved aside, its commit is on ${stray}`]);
  });

  test('a second name at the head, which needs no stray branch, is told as well', async () => {
    const w = world();
    copyFileSync(w.ledger, join(w.outbox, 'ledger.jsonl'));
    git(w.s, 'pack-refs', '--all');
    git(w.s, 'checkout', '-q', '-b', 'Main');
    const out: string[] = [];
    expect(await main(['restore', '--pins', w.pinsDir], { ...lax, out: (l) => out.push(l), log: (l) => out.push(l) })).toBe(0);
    expect(out).toEqual(['restored: main is back at the signed head', 'HEAD was set back to main', 'the branch Main was moved aside']);
  });

  test('rules that were in .git/info/attributes are told on a line of their own', async () => {
    const w = world();
    copyFileSync(w.ledger, join(w.outbox, 'ledger.jsonl'));
    writeFileSync(join(w.s, '.git', 'info', 'attributes'), '*.txt text eol=crlf\n');
    const out: string[] = [];
    expect(await main(['restore', '--pins', w.pinsDir], { ...lax, out: (l) => out.push(l), log: (l) => out.push(l) })).toBe(0);
    expect(out).toEqual(['restored: main is back at the signed head', 'the rules in .git/info/attributes were moved aside']);
  });

  test('a file that is not what was signed is put right, and told on a line of its own', async () => {
    const w = world();
    copyFileSync(w.ledger, join(w.outbox, 'ledger.jsonl'));
    // The same size, and hidden from git status by a planted attributes file.
    writeFileSync(join(w.s, '.gitattributes'), 'a.txt working-tree-encoding=IBM037\n');
    writeFileSync(join(w.s, 'a.txt'), Buffer.from([0xa9, 0x85, 0x99, 0x96]));
    const out: string[] = [];
    expect(await main(['restore', '--pins', w.pinsDir], { ...lax, now: onThatDay, out: (l) => out.push(l), log: (l) => out.push(l) })).toBe(0);
    expect(out).toEqual(['restored: main is back at the signed head', `a.txt was not what was signed; it was moved into .git/guard-restored-${onThatDay()}/checkout`]);
    expect(readdirSync(w.inbox)).toEqual([`restore-${onThatDay()}.notice`]);
  });

  test('a file that git writes otherwise than it was signed: one line with its name, exit 1, nothing moved, and no notice for the guard', async () => {
    const w = world();
    // git writes the hash of such a file into it, each time it writes it.
    writeFileSync(join(w.s, '.gitattributes'), 'a.txt ident\n');
    writeFileSync(join(w.s, 'a.txt'), '$Id$\n');
    git(w.s, 'add', '.gitattributes', 'a.txt');
    git(w.s, 'commit', '-q', '-m', 'one');
    const c1 = git(w.s, 'rev-parse', 'HEAD');
    git(w.s, 'reset', '-q', '--hard', w.c0);
    appendLine(w.ledger, w.k1.privateKey, { seq: 1, prev: headOf(lines(w.ledger, pinned(w))), project: 'acme-shop', kind: 'landing', old: w.c0, new: c1, ids: [], time: 1001 });
    copyFileSync(w.ledger, join(w.outbox, 'ledger.jsonl'));
    const out: string[] = [];
    expect(await main(['restore', '--pins', w.pinsDir], { ...lax, now: onThatDay, out: (l) => out.push(l), log: (l) => out.push(l) })).toBe(1);
    expect(out).toHaveLength(1);
    expect(out[0]!.split('\n')).toHaveLength(1);
    expect(out[0]).toMatch(/^refused: main is at the head, but a\.txt was not checked: its attributes ask for ident, /);
    expect(existsSync(join(w.s, '.git', `guard-restored-${onThatDay()}`, 'checkout'))).toBe(false);
    // As git wrote it.
    expect(readFileSync(join(w.s, 'a.txt'), 'utf8')).toBe(`$Id: ${git(w.s, 'rev-parse', `${c1}:a.txt`)} $\n`);
    expect(readdirSync(w.inbox)).toEqual([]);
  });

  test('a refusal after a second name moved says where its commit is', async () => {
    const { w, stray } = secondName();
    writeFileSync(join(w.s, 'a.txt'), 'edited');
    const out: string[] = [];
    expect(await main(['restore', '--pins', w.pinsDir], { ...lax, now: onThatDay, out: (l) => out.push(l), log: (l) => out.push(l) })).toBe(1);
    expect(out).toEqual([`refused: the checkout is dirty; put the changed files back, or commit them with git commit -a, and run restore again: that commit is then kept on a stray branch; the .git folder was cleaned and main is unchanged; HEAD was set back to main; the branch Main was moved aside, its commit is on ${stray}`]);
  });

  test('bad usage exits 2', async () => {
    const w = world();
    const log = () => undefined;
    expect(await main(['restore'], { ...lax, log })).toBe(2);
    expect(await main(['restore', '--pins', 'pins'], { ...lax, log })).toBe(2);
    expect(await main(['restore', '--pins', w.pinsDir, '--key', join(w.root, 'guard-key.pem')], { ...lax, log })).toBe(2);
    expect(await main(['restore', '--test-root', w.root], { ...lax, log })).toBe(2);
  });

  test('pins are strict unless a test says otherwise', async () => {
    const w = world();
    copyFileSync(w.ledger, join(w.outbox, 'ledger.jsonl'));
    const out: string[] = [];
    expect(await main(['restore', '--pins', w.pinsDir], { out: (l) => out.push(l), log: (l) => out.push(l) })).toBe(1);
    expect(out.join('\n')).toMatch(/pins/);
  });
});

describe('guard recover', () => {
  /** k1 installs and hands over to k2, then k2 is lost: k3 is made and pinned as 3. */
  function lost() {
    const w = world();
    const k2 = testKeyPair();
    const k3 = testKeyPair();
    pin(w, 2, k2);
    keyLine(w, w.k1, k2, w.k1, pinned(w));
    const candidate = join(w.root, 'candidate.jsonl');
    copyFileSync(w.ledger, candidate);
    // GitHub holds the install line, at c0
    writeFileSync(ghLedgerOf(w), readFileSync(candidate, 'utf8').split('\n')[0] + '\n');
    rmSync(w.ledger);
    pin(w, 3, k3);
    setKey(w.root, k3);
    return { w, k2, k3, candidate };
  }
  const ghLedgerOf = (w: World) => join(w.root, 'github-ledger.jsonl');
  const args = (w: World, candidate: string, floor: number | string, gh: { ledger?: string; main?: string } = {}) => [
    'recover', '--pins', w.pinsDir, '--candidate', candidate, '--floor', String(floor), '--github-ledger', gh.ledger ?? ghLedgerOf(w), '--github-main', gh.main ?? w.c0,
  ];
  const deps = (answer: string, out: string[]): CliDeps => ({ pinsStrict: false, readLine: async () => answer, out: (l) => out.push(l), log: (l) => out.push(l), now: () => 9000 });

  test('on yes: prints the new fingerprint, appends a key line signed by the new key, and installs the ledger', async () => {
    const { w, k2, k3, candidate } = lost();
    const out: string[] = [];
    expect(await main(args(w, candidate, 1), deps('yes', out))).toBe(0);
    expect(out.join('\n')).toContain(fingerprint(k3.publicKey));
    const ls = lines(w.ledger, pinned(w));
    expect(ls).toHaveLength(3);
    expect(ls[2]).toMatchObject({ seq: 2, kind: 'key', old: fingerprint(k2.publicKey), new: fingerprint(k3.publicKey), time: 9000 });
    expect(readFileSync(w.ledger, 'utf8').startsWith(readFileSync(candidate, 'utf8'))).toBe(true);
    expect(readdirSync(w.root).filter((n) => n.startsWith('.recover'))).toEqual([]);
    // and the daemon starts with the new key and signs
    const c1 = ask(w, w.c0, 'r1');
    expect(await runUntil(w, join(w.outbox, `signed-${c1}.json`))).toEqual([]);
    expect(signedBy(join(w.outbox, `signed-${c1}.json`), k3.publicKey)).toBe(true);
  });

  test('keeps a ledger it replaces beside the new one', async () => {
    const { w, candidate } = lost();
    writeFileSync(w.ledger, 'torn');
    const out: string[] = [];
    expect(await main(args(w, candidate, 1), deps('yes', out))).toBe(0);
    expect(readdirSync(w.root).filter((n) => n.startsWith('ledger.jsonl.replaced-'))).toHaveLength(1);
  });

  test('refuses below the floor, and writes nothing', async () => {
    const { w, candidate } = lost();
    const out: string[] = [];
    expect(await main(args(w, candidate, 2), deps('yes', out))).toBe(1);
    expect(out.join('\n')).toMatch(/floor/);
    expect(existsSync(w.ledger)).toBe(false);
  });

  test('refuses a broken chain', async () => {
    const { w, candidate } = lost();
    writeFileSync(candidate, readFileSync(candidate, 'utf8').replace('"install"', '"landing"'));
    const out: string[] = [];
    expect(await main(args(w, candidate, 0), deps('yes', out))).toBe(1);
    expect(out.join('\n')).toMatch(/does not verify/);
    expect(existsSync(w.ledger)).toBe(false);
  });

  test('refuses without yes, and never asks before the checks pass', async () => {
    const { w, candidate } = lost();
    for (const answer of ['no', '', 'yes please', 'YES']) {
      const out: string[] = [];
      expect(await main(args(w, candidate, 1), deps(answer, out)), answer).toBe(1);
      expect(existsSync(w.ledger)).toBe(false);
    }
    let asked = false;
    const out: string[] = [];
    expect(await main(args(w, candidate, 5), { ...deps('yes', out), readLine: async () => ((asked = true), 'yes') })).toBe(1);
    expect(asked).toBe(false);
  });

  test('refuses a key that is not pinned, or already in force', async () => {
    const { w, k2, candidate } = lost();
    setKey(w.root, testKeyPair());
    const out: string[] = [];
    expect(await main(args(w, candidate, 1), deps('yes', out))).toBe(1);
    expect(out.join('\n')).toMatch(/not pinned/);
    setKey(w.root, k2);
    expect(await main(args(w, candidate, 1), deps('yes', out))).toBe(1);
    expect(out.join('\n')).toMatch(/already in force|in force before/);
    expect(existsSync(w.ledger)).toBe(false);
  });

  test("refuses a head the guard's repository does not hold", async () => {
    const { w, candidate } = lost();
    rmSync(w.g, { recursive: true });
    git(w.root, 'init', '-q', '--bare', w.g);
    git(w.g, 'config', 'gc.auto', '0');
    git(w.g, 'config', 'maintenance.auto', 'false');
    const out: string[] = [];
    expect(await main(args(w, candidate, 1), deps('yes', out))).toBe(1);
    expect(out.join('\n')).toMatch(/head/);
  });

  test('refuses a guard ledger longer than the candidate', async () => {
    const { w, candidate } = lost();
    copyFileSync(candidate, w.ledger);
    const short = join(w.root, 'short.jsonl');
    writeFileSync(short, readFileSync(candidate, 'utf8').split('\n')[0] + '\n');
    const out: string[] = [];
    expect(await main(args(w, short, 0), deps('yes', out))).toBe(1);
    expect(out.join('\n')).toMatch(/longer/);
  });

  test('bad usage exits 2', async () => {
    const { w, candidate } = lost();
    const out: string[] = [];
    expect(await main(['recover', '--pins', w.pinsDir, '--candidate', candidate], deps('yes', out))).toBe(2);
    expect(await main(['recover', '--pins', w.pinsDir, '--candidate', candidate, '--floor', '1'], deps('yes', out))).toBe(2);
    expect(await main(['recover', '--pins', w.pinsDir, '--candidate', candidate, '--floor', '1', '--github-ledger', ghLedgerOf(w)], deps('yes', out))).toBe(2);
    expect(await main(args(w, candidate, 1, { main: 'C0FFEE' }), deps('yes', out))).toBe(2);
    expect(await main(args(w, candidate, 1, { main: w.c0.slice(1) }), deps('yes', out))).toBe(2);
    expect(await main(args(w, candidate, 1, { ledger: 'github-ledger.jsonl' }), deps('yes', out))).toBe(2);
    expect(await main(args(w, candidate, 'x'), deps('yes', out))).toBe(2);
    expect(await main(args(w, candidate, -1), deps('yes', out))).toBe(2);
    expect(await main(args(w, 'candidate.jsonl', 1), deps('yes', out))).toBe(2);
  });

  const QUESTION = 'type yes to append a key line for it and install this ledger';
  const leftOver = (w: World) => readdirSync(w.root).filter((n) => n.startsWith('.recover'));
  const until = async (holds: () => boolean) => {
    for (let i = 0; i < 1200 && !holds(); i++) await sleep(25);
    expect(holds()).toBe(true);
  };

  /**
   * A stand-in for a terminal on the input, with `cat` behind it: what is typed into it is what the program reads. With
   * `failsAt` the terminal cannot be set to that, and node says so as it does, by an error event.
   */
  function standIn(failsAt?: boolean) {
    const modes: boolean[] = [];
    const cat = startGroup('/bin/cat', [], { PATH: '/usr/bin:/bin' });
    const setRawMode = (raw: boolean) => {
      modes.push(raw);
      if (raw === failsAt) cat.stdout.emit('error', new Error('setRawMode EIO'));
      return input;
    };
    const input = Object.assign(cat.stdout, { isTTY: true, setRawMode });
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin);
    return { keys: cat.stdin, modes };
  }
  /** recover as it reads for itself, on the stand-in, with `typed` waiting there before it starts. */
  function atStandIn(typed: string, failsAt?: boolean) {
    const { w, candidate } = lost();
    const t = standIn(failsAt);
    t.keys.write(typed);
    const out: string[] = [];
    let code: number | undefined;
    const done = main(args(w, candidate, 1), { pinsStrict: false, out: (l) => out.push(l), log: (l) => out.push(l), now: () => 9000 }).then((c) => (code = c));
    return { ...t, w, out, done, code: () => code };
  }

  test.each([
    ['yes and Return', 'yes\n'],
    ['yes without Return', 'yes'],
  ])('on a terminal, %s typed before the question does not answer it', async (_name, typed) => {
    const r = atStandIn(typed);
    await until(() => r.out.includes(QUESTION));
    // The terminal was given back before the question was printed.
    expect(r.modes).toEqual([true, false]);
    await sleep(200);
    expect(r.code()).toBeUndefined();
    r.keys.write('\n');
    expect(await r.done).toBe(1);
    expect(r.out.at(-1)).toBe('refused: not confirmed');
    expect(existsSync(r.w.ledger)).toBe(false);
  });

  test('on a terminal, a yes typed at the question answers it', async () => {
    const r = atStandIn('');
    await until(() => r.out.includes(QUESTION));
    r.keys.write('yes\n');
    expect(await r.done).toBe(0);
    expect(existsSync(r.w.ledger)).toBe(true);
  });

  test('on a terminal, ^C before the question is printed is a refusal, and nothing is written', async () => {
    const r = atStandIn('ye\u0003');
    await until(() => r.code() !== undefined || r.out.includes(QUESTION));
    r.keys.write('yes\n');
    expect(await r.done).toBe(1);
    expect(r.out).not.toContain(QUESTION);
    expect(r.out.at(-1)).toBe('refused: not confirmed');
    expect(r.modes).toEqual([true, false]);
    expect(existsSync(r.w.ledger)).toBe(false);
    expect(leftOver(r.w)).toEqual([]);
  });

  /** How a run on the stand-in ended. */
  const stoodBy = async (r: ReturnType<typeof atStandIn>) => ({ code: await r.done, said: r.out.at(-1), installed: existsSync(r.w.ledger), copies: leftOver(r.w) });
  const NOT_CONFIRMED = { code: 1, said: 'refused: not confirmed', installed: false, copies: [] };

  test('on a terminal, input that never pauses is a refusal once the time is up, and is not followed by the question', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const r = atStandIn('');
    let heard = 0;
    process.stdin.on('data', () => (heard += 1));
    // A yes every 300 ms of the clock, for longer than the 20 s that are read.
    for (let i = 0; i < 80 && r.code() === undefined && !r.out.includes(QUESTION); i++) {
      const before = heard;
      r.keys.write('yes\n');
      while (heard === before && r.modes.length === 1) await new Promise((res) => setImmediate(res));
      await vi.advanceTimersByTimeAsync(300);
    }
    vi.useRealTimers();
    r.keys.write('yes\n');
    expect(await stoodBy(r)).toEqual(NOT_CONFIRMED);
    expect(r.out).not.toContain(QUESTION);
  });

  // As after a stop: the second is over and the key is there, and node runs what is due before it reads.
  test('on a terminal, a yes that came while the program was held up past the quiet second does not answer', async () => {
    const r = atStandIn('');
    await new Promise((res) => setImmediate(res));
    r.keys.write('yes\n');
    execFileSync('/bin/sleep', ['2']);
    await until(() => r.out.includes(QUESTION));
    await sleep(200);
    expect(r.code()).toBeUndefined();
    r.keys.write('\n');
    expect(await stoodBy(r)).toEqual(NOT_CONFIRMED);
  });

  test('on a terminal, the input ends during the quiet second: not confirmed, and no copy is left', async () => {
    const r = atStandIn('');
    r.keys.end();
    expect(await stoodBy(r)).toEqual(NOT_CONFIRMED);
    expect(r.out).not.toContain(QUESTION);
  });

  test('on a terminal that cannot be set to give each key: not confirmed, and no copy is left', async () => {
    const r = atStandIn('', true);
    r.keys.write('yes\n');
    expect(await stoodBy(r)).toEqual(NOT_CONFIRMED);
    expect(r.out).not.toContain(QUESTION);
  });

  test('on a terminal that cannot be set back, as when it is gone: it ends as a refusal, and no copy is left', async () => {
    const r = atStandIn('', false);
    await until(() => r.code() !== undefined || r.out.includes(QUESTION));
    r.keys.end();
    expect(await stoodBy(r)).toEqual(NOT_CONFIRMED);
  });

  /**
   * The real program, started by a small module of its own: pins that must belong to root cannot be had here. Its argv
   * and environment are what a row gives the program.
   */
  function program() {
    const { w, candidate } = lost();
    const start = join(w.root, 'start.mjs');
    writeFileSync(start, `import { main } from ${JSON.stringify(new URL('./cli.ts', import.meta.url).href)};\nprocess.exit(await main(process.argv.slice(2), { pinsStrict: false }));\n`);
    return { w, argv: [start, ...args(w, candidate, 1)], env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: w.root, TMPDIR: w.root, ...DEV_TOOLS } };
  }
  const ended = (child: ReturnType<typeof startGroup>) => new Promise<number | null>((res) => child.on('close', res));

  test('from a pipe one input answers, though the yes is there before the question', async () => {
    const { w, argv, env } = program();
    const child = startGroup(process.execPath, argv, env);
    let said = '';
    child.stdout.on('data', (d) => (said += d));
    child.stderr.on('data', (d) => (said += d));
    child.stdin.end('yes\n');
    expect(await ended(child), said).toBe(0);
    expect(said).toContain(QUESTION);
    expect(existsSync(w.ledger)).toBe(true);
  }, 30_000);

  test('the input and both outputs close at the question: it ends by itself, nothing is appended, no copy is left', async () => {
    const { w, argv, env } = program();
    const child = startGroup(process.execPath, argv, env);
    let said = '';
    child.stdout.on('data', (d) => {
      said += d;
      if (!said.includes(QUESTION)) return;
      child.stdout.destroy();
      child.stderr.destroy();
      child.stdin.destroy();
    });
    const code = await Promise.race([ended(child), sleep(20_000).then(() => 'still there')]);
    expect(code, said).toBe(1);
    expect(existsSync(w.ledger)).toBe(false);
    expect(leftOver(w)).toEqual([]);
  }, 30_000);

  test(`a terminal can be had here, or the rows of recover at one may be skipped${SKIPPED}`, () => {
    if (!HAS_TERMINAL && MUST_RUN) throw new Error(`these rows must run here; ${NO_TERMINAL}`);
  });

  describe.skipIf(!HAS_TERMINAL)(`at a terminal${SKIPPED}`, () => {
    // Each step is one line of Tcl. Texts go as hex, so that nothing in them is read as Tcl.
    const hex = (text: string) => Buffer.from(text, 'latin1').toString('hex');
    const await_ = (text: string) => `await ${hex(text)}`;
    const send = (text: string) => `put ${hex(text)}`;
    // For so many seconds the run must neither say its code nor end.
    const stillThere = (seconds: number) => `expect -timeout ${seconds} -ex code= {puts ENDED-EARLY; exit 98} eof {puts ENDED-EARLY; exit 98} timeout {}`;
    const TCL = [
      'set timeout 20',
      'if {[lindex $argv 0] eq "--"} { set argv [lrange $argv 1 end] }',
      'spawn -noecho /bin/sh {*}$argv',
      'puts "spawned=[exp_pid]"',
      'flush stdout',
      'proc await {h} { global spawn_id; set p [binary format H* $h]; expect -ex $p {} timeout {puts TIMEOUT; exit 99} eof {puts ENDED-EARLY; exit 98} }',
      'proc put {h} { global spawn_id; send -- [binary format H* $h] }',
      // The program's own number, said by the shell that becomes it.
      'proc own {} { global spawn_id nodepid; expect -re {pid=([0-9]+)\\r} {set nodepid $expect_out(1,string)} timeout {puts TIMEOUT; exit 99} eof {puts ENDED-EARLY; exit 98} }',
      'proc signal {name} { global nodepid; exec /bin/kill -$name $nodepid }',
    ];
    const DRIVER = [
      // The kernel sets PENDIN (0x20000000 of lflag) itself when a terminal goes back to line mode, until the next read.
      'no_pendin() { lf=${1#*:lflag=}; lf=${lf%%:*}; echo "${1%%:lflag=*}:lflag=$(printf %x $((0x$lf & ~0x20000000)))${1#*:lflag=$lf}"; }',
      'before=$(/bin/stty -g)',
      'echo ready-for-run',
      // What a row types first is there before the program is.
      '/bin/sleep 1',
      // The number printed is the program's own: the shell that says it becomes the program.
      'run() { /bin/sh -c \'echo "pid=$$" >/dev/tty; exec "$0" "$@"\' "$@"; }',
      'if [ -n "$PIPED" ]; then { run "$@"; echo $? >"$PIPED"; } | /bin/cat; code=$(/bin/cat "$PIPED"); else run "$@"; code=$?; fi',
      'after=$(/bin/stty -g)',
      'echo "code=$code"',
      'if [ "$(no_pendin "$before")" = "$(no_pendin "$after")" ]; then echo stty=same; else echo stty=changed; echo "before $before"; echo "after $after"; fi',
      // Whatever is left, a part of a line too: read key by key until a second passes with nothing.
      '/bin/stty -icanon -echo min 0 time 10',
      'echo left-begin',
      '/bin/cat',
      'echo left-end',
    ];

    async function terminal(steps: string[], o: { piped?: boolean } = {}) {
      const { w, argv, env } = program();
      const script = join(w.root, 'steps.exp');
      const driver = join(w.root, 'driver.sh');
      writeFileSync(script, `${[...TCL, ...steps, 'expect eof {} timeout {puts TIMEOUT; exit 99}'].join('\n')}\n`);
      writeFileSync(driver, `${DRIVER.join('\n')}\n`);
      const child = startGroup(EXPECT, ['-f', script, '--', driver, process.execPath, ...argv], { ...env, TERM: 'dumb', PIPED: o.piped === true ? join(w.root, 'status') : '' });
      let raw = '';
      child.stdout.on('data', (d) => {
        raw += d;
        // What expect starts has a session of its own.
        const spawned = /^spawned=(\d+)/m.exec(raw)?.[1];
        if (spawned !== undefined) groups.add(Number(spawned));
      });
      child.stderr.on('data', (d) => (raw += d));
      child.stdin.end();
      const status = await ended(child);
      const out = raw.replaceAll('\r', '');
      expect(status, out).toBe(0);
      return {
        w,
        out,
        code: Number(/^code=(\d+)$/m.exec(out)?.[1] ?? -1),
        settings: /^stty=(\w+)$/m.exec(out)?.[1],
        left: /left-begin\n([\s\S]*)left-end/.exec(out)?.[1],
      };
    }
    /** How it ended: the code, the terminal's settings, what is left on the input, and whether the ledger was installed. */
    const end = (r: Awaited<ReturnType<typeof terminal>>) => ({ code: r.code, settings: r.settings, left: r.left, installed: existsSync(r.w.ledger), copies: leftOver(r.w) });
    const REFUSED = { code: 1, settings: 'same', left: '', installed: false, copies: [] };

    test.each([
      ['yes and Return', 'yes\r'],
      ['yes without Return', 'yes'],
      ['yes and Return in a bracketed paste', '\u001b[200~yes\r\u001b[201~'],
    ])('%s typed before the question, then Return at it: not confirmed', async (_name, typed) => {
      const r = await terminal([await_('ready-for-run'), send(typed), await_(QUESTION), stillThere(2), send('\r')]);
      expect(end(r), r.out).toEqual(REFUSED);
      expect(r.out).toContain('refused: not confirmed');
    }, 60_000);

    test('a yes typed at the question answers it', async () => {
      const r = await terminal([await_(QUESTION), send('yes\r')]);
      expect(end(r), r.out).toEqual({ ...REFUSED, code: 0, installed: true });
    }, 60_000);

    test('stopped in the quiet second, yes and Return, continued after it: still waiting at the question', async () => {
      const r = await terminal(['own', await_('new key fingerprint:'), 'after 200', 'signal STOP', send('yes\r'), 'after 2000', 'signal CONT', await_(QUESTION), stillThere(3), send('\r')]);
      expect(end(r), r.out).toEqual(REFUSED);
      expect(r.out).toContain('refused: not confirmed');
    }, 60_000);

    test('with the output a pipe and the input a terminal, a yes typed at the question answers it', async () => {
      const r = await terminal([await_(QUESTION), send('yes\r')], { piped: true });
      expect(end(r), r.out).toEqual({ ...REFUSED, code: 0, installed: true });
    }, 60_000);

    test('with the output a pipe and the input a terminal, a yes typed before the question does not answer it', async () => {
      const r = await terminal([await_('ready-for-run'), send('yes\r'), await_(QUESTION), stillThere(2), send('\r')], { piped: true });
      expect(end(r), r.out).toEqual(REFUSED);
      expect(r.out).toContain('refused: not confirmed');
    }, 60_000);

    test('^C before the question is printed: not confirmed', async () => {
      // The pause lets the program set the terminal; before that, ^C is a signal.
      const r = await terminal([await_('new key fingerprint:'), 'after 300', send('\u0003')]);
      expect(end(r), r.out).toEqual(REFUSED);
      expect(r.out).toContain('refused: not confirmed');
      expect(r.out).not.toContain(QUESTION);
    }, 60_000);
  });
});

describe('guard recover never rolls back or forks (design 6.9 step 4)', () => {
  type Rich = { w: World; k2: Keys; k3: Keys; c1: string; c2: string; cx: string; real: string[] };
  /** A commit on top of `parent` in the sessions' repository, fetched into the guard's repository. */
  function commit(w: World, parent: string, tag: string): string {
    git(w.s, 'checkout', '-q', '-B', 'work', parent);
    writeFileSync(join(w.s, `${tag}.txt`), tag);
    git(w.s, 'add', `${tag}.txt`);
    git(w.s, 'commit', '-q', '-m', tag);
    const c = git(w.s, 'rev-parse', 'HEAD');
    git(w.s, 'checkout', '-q', 'main');
    git(w.g, 'fetch', '-q', w.s, `${c}:refs/heads/t-${tag}`);
    return c;
  }
  /** Appends a landing line old -> new to `path`, signed by `k`. */
  function land(path: string, k: Keys, pubs: KeyObject[], old: string, nw: string): void {
    const ls = lines(path, pubs);
    appendLine(path, k.privateKey, { seq: ls.length, prev: headOf(ls), project: 'acme-shop', kind: 'landing', old, new: nw, ids: [], time: ls[ls.length - 1]!.time + 1 });
  }
  /**
   * The real ledger: 0 install c0 (k1), 1 landing c0->c1 (k1), 2 key k1->k2 (k1), 3 landing c1->c2 (k2).
   * k2 is lost; k3 is made and pinned as 3. `real[n]` is the real ledger's first n lines, as text. No guard ledger is left.
   */
  function rich(): Rich {
    const w = world();
    const k2 = testKeyPair();
    const k3 = testKeyPair();
    pin(w, 2, k2);
    const c1 = commit(w, w.c0, 'one');
    const c2 = commit(w, c1, 'two');
    const cx = commit(w, c1, 'other');
    land(w.ledger, w.k1, pinned(w), w.c0, c1);
    keyLine(w, w.k1, k2, w.k1, pinned(w));
    land(w.ledger, k2, pinned(w), c1, c2);
    const text = readFileSync(w.ledger, 'utf8').split('\n').slice(0, -1);
    const real = [0, 1, 2, 3, 4].map((n) => text.slice(0, n).map((l) => `${l}\n`).join(''));
    rmSync(w.ledger);
    pin(w, 3, k3);
    setKey(w.root, k3);
    return { w, k2, k3, c1, c2, cx, real };
  }
  const file = (w: World, name: string, text: string) => {
    const p = join(w.root, name);
    writeFileSync(p, text);
    return p;
  };
  const deps = (out: string[]): CliDeps => ({ pinsStrict: false, readLine: async () => 'yes', out: (l) => out.push(l), log: (l) => out.push(l), now: () => 9000 });
  const go = (w: World, candidate: string, gh: { ledger: string; main: string }, floor = 0) =>
    ['recover', '--pins', w.pinsDir, '--candidate', candidate, '--floor', String(floor), '--github-ledger', gh.ledger, '--github-main', gh.main];
  /** Runs recover and returns its exit code and lines; on a refusal the guard ledger must be as it was. */
  async function attempt(w: World, a: string[]): Promise<{ code: number; text: string }> {
    const before = existsSync(w.ledger) ? readFileSync(w.ledger, 'utf8') : null;
    const out: string[] = [];
    const code = await main(a, deps(out));
    if (code !== 0) expect(existsSync(w.ledger) ? readFileSync(w.ledger, 'utf8') : null).toBe(before);
    return { code, text: out.join('\n') };
  }

  test('a good candidate is accepted: the guard ledger and GitHub ledger are prefixes, and GitHub main is in it', async () => {
    const r = rich();
    writeFileSync(r.w.ledger, r.real[3]!);
    const res = await attempt(r.w, go(r.w, file(r.w, 'cand.jsonl', r.real[4]!), { ledger: file(r.w, 'gh.jsonl', r.real[2]!), main: r.c1 }, 3));
    expect(res.code, res.text).toBe(0);
    const ls = lines(r.w.ledger, pinned(r.w));
    expect(ls.map((l) => l.kind)).toEqual(['install', 'landing', 'key', 'landing', 'key']);
    expect(ls[4]).toMatchObject({ old: fingerprint(r.k2.publicKey), new: fingerprint(r.k3.publicKey) });
    // GitHub's main may also be the head itself, and GitHub's ledger the whole candidate
    const s = rich();
    const again = await attempt(s.w, go(s.w, file(s.w, 'cand.jsonl', s.real[4]!), { ledger: file(s.w, 'gh.jsonl', s.real[4]!), main: s.c2 }));
    expect(again.code, again.text).toBe(0);
  });

  test('a candidate shorter than the guard ledger is refused', async () => {
    const r = rich();
    writeFileSync(r.w.ledger, r.real[4]!);
    const res = await attempt(r.w, go(r.w, file(r.w, 'cand.jsonl', r.real[3]!), { ledger: file(r.w, 'gh.jsonl', r.real[2]!), main: r.c1 }));
    expect(res.code).toBe(1);
    expect(res.text).toMatch(/refused: the guard's ledger .*prefix/);
  });

  test('a fork of equal length is refused', async () => {
    const r = rich();
    writeFileSync(r.w.ledger, r.real[4]!);
    const fork = file(r.w, 'cand.jsonl', r.real[3]!);
    land(fork, r.k2, pinned(r.w), r.c1, r.cx);
    expect(lines(fork, pinned(r.w))).toHaveLength(4);
    const res = await attempt(r.w, go(r.w, fork, { ledger: file(r.w, 'gh.jsonl', r.real[2]!), main: r.c1 }));
    expect(res.code).toBe(1);
    expect(res.text).toMatch(/refused: the guard's ledger .*prefix/);
  });

  test('a fork signed by a retired key that leaves out the later key line is refused', async () => {
    const r = rich();
    // it verifies under the pinned keys on its own: k1 never handed over in it
    const fork = file(r.w, 'cand.jsonl', r.real[2]!);
    land(fork, r.w.k1, pinned(r.w), r.c1, r.cx);
    land(fork, r.w.k1, pinned(r.w), r.cx, r.c2);
    expect(lines(fork, pinned(r.w)).map((l) => l.kind)).toEqual(['install', 'landing', 'landing', 'landing']);
    // against the guard's own ledger
    writeFileSync(r.w.ledger, r.real[4]!);
    const res = await attempt(r.w, go(r.w, fork, { ledger: file(r.w, 'gh.jsonl', r.real[2]!), main: r.c1 }));
    expect(res.code).toBe(1);
    expect(res.text).toMatch(/refused: the guard's ledger .*prefix/);
    // and with the guard's ledger lost, against GitHub's, which holds the key line
    rmSync(r.w.ledger);
    const gh = await attempt(r.w, go(r.w, fork, { ledger: file(r.w, 'gh.jsonl', r.real[3]!), main: r.c1 }));
    expect(gh.code).toBe(1);
    expect(gh.text).toMatch(/refused: GitHub's ledger .*prefix/);
  });

  test("a candidate lacking GitHub's ledger as its prefix is refused", async () => {
    const r = rich();
    const res = await attempt(r.w, go(r.w, file(r.w, 'cand.jsonl', r.real[3]!), { ledger: file(r.w, 'gh.jsonl', r.real[4]!), main: r.c2 }));
    expect(res.code).toBe(1);
    expect(res.text).toMatch(/refused: GitHub's ledger .*prefix/);
    expect(res.text).toMatch(/not a byte prefix of the candidate.*; that is not recovered here$/m);
    expect(existsSync(r.w.ledger)).toBe(false);
  });

  test("GitHub's main not in the candidate is refused", async () => {
    const r = rich();
    for (const m of [r.cx, 'f'.repeat(40)]) {
      const res = await attempt(r.w, go(r.w, file(r.w, 'cand.jsonl', r.real[4]!), { ledger: file(r.w, 'gh.jsonl', r.real[4]!), main: m }));
      expect(res.code, m).toBe(1);
      expect(res.text, m).toMatch(/refused: GitHub's main .* is not the new of a line/);
      expect(existsSync(r.w.ledger)).toBe(false);
    }
  });

  test("GitHub's ledger must verify under the pinned keys", async () => {
    const r = rich();
    const res = await attempt(r.w, go(r.w, file(r.w, 'cand.jsonl', r.real[4]!), { ledger: file(r.w, 'gh.jsonl', r.real[2]!.replace('"install"', '"landing"')), main: r.c1 }));
    expect(res.code).toBe(1);
    expect(res.text).toMatch(/refused: GitHub's ledger does not verify/);
  });

  test("the guard's local guard/ledger branch is never cut: GitHub's shorter ledger is refused, the branch's own is accepted, and the copy does not diverge after", async () => {
    const r = rich();
    git(r.w.g, 'update-ref', 'refs/heads/main', r.c2);
    const ctx = { target: loadPins(r.w.pinsDir, { strict: false }).target, guardRepo: r.w.g, ledgerPath: r.w.ledger, work: join(r.w.root, 'work') };
    const noToken = async (): Promise<string> => {
      throw new Error('no token in this test');
    };
    // the guard held all four lines and committed them to its local branch; GitHub got only three; then the ledger file is lost
    writeFileSync(r.w.ledger, r.real[4]!);
    expect(await pushSigned(ctx, noToken)).toMatchObject({ pushed: false, error: 'token' });
    expect(git(r.w.g, 'show', 'refs/heads/guard/ledger:ledger.jsonl') + '\n').toBe(r.real[4]);
    rmSync(r.w.ledger);
    const gh = { ledger: file(r.w, 'gh.jsonl', r.real[3]!), main: r.c1 };
    const behind = await attempt(r.w, go(r.w, file(r.w, 'cand.jsonl', r.real[3]!), gh));
    expect(behind.code).toBe(1);
    expect(behind.text).toMatch(/refused: the guard's local guard\/ledger branch .*prefix/);
    expect(existsSync(r.w.ledger)).toBe(false);
    const ok = await attempt(r.w, go(r.w, file(r.w, 'cand2.jsonl', r.real[4]!), gh));
    expect(ok.code, ok.text).toBe(0);
    expect(lines(r.w.ledger, pinned(r.w))).toHaveLength(5);
    // the copy job takes the recovered ledger on from its branch: no ledger-branch-diverged
    const after = await pushSigned(ctx, noToken);
    expect(after.error).toBe('token');
    expect(git(r.w.g, 'show', 'refs/heads/guard/ledger:ledger.jsonl') + '\n').toBe(readFileSync(r.w.ledger, 'utf8'));
  });

  test('below the floor it refuses and points to the checklist: naming a head by hand is not done here', async () => {
    const r = rich();
    const res = await attempt(r.w, go(r.w, file(r.w, 'cand.jsonl', r.real[4]!), { ledger: file(r.w, 'gh.jsonl', r.real[4]!), main: r.c2 }, 9));
    expect(res.code).toBe(1);
    expect(res.text).toMatch(/below the floor 9; that is not recovered here$/m);
  });
});
