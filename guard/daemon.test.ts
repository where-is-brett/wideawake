import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { getEventListeners } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { main } from './cli.ts';
import type { CopyResult } from './copy.ts';
import { createDaemon, GuardFatal, idle, loadWatch, runForever, runOnce, type DaemonContext, type DaemonOptions } from './daemon.ts';
import { appendLine, GENESIS_PREV, headOf, readChain, type LedgerLine } from './ledger.ts';
import { loadPins } from './pins.ts';
import { restore } from './restore.ts';
import { GuardCwdLost, takeFile } from './safe-path.ts';
import { fingerprint, signBytes, testKeyPair, verifyBytes } from './sign.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';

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
    env: { PATH: '/usr/bin:/bin', HOME: cwd, DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...IDENT },
  }).trim();

type World = {
  root: string;
  s: string;
  g: string;
  gh: string;
  inbox: string;
  outbox: string;
  work: string;
  ledger: string;
  pinsDir: string;
  keys: ReturnType<typeof testKeyPair>;
  c0: string;
  clock: { t: number };
  logs: string[];
};

function world(): World {
  const root = realpathSync(makeTmp('daemon'));
  const [s, g, gh, inbox, outbox, work, pinsDir] = ['sessions', 'guard.git', 'github.git', 'inbox', 'outbox', 'work', 'pins'].map((n) => join(root, n)) as [string, string, string, string, string, string, string];
  for (const d of [s, inbox, outbox, work, pinsDir]) mkdirSync(d);
  git(s, 'init', '-q', '-b', 'main');
  writeFileSync(join(s, 'a.txt'), 'zero');
  git(s, 'add', 'a.txt');
  git(s, 'commit', '-q', '-m', 'zero');
  const c0 = git(s, 'rev-parse', 'HEAD');
  git(root, 'init', '-q', '--bare', g);
  git(root, 'init', '-q', '--bare', gh);
  git(g, 'fetch', '-q', s, 'main:refs/heads/main');
  const keys = testKeyPair();
  const ledger = join(root, 'ledger.jsonl');
  appendLine(ledger, keys.privateKey, { seq: 0, prev: GENESIS_PREV, project: 'acme-shop', kind: 'install', old: '', new: c0, ids: [], time: 1000 });
  // the pins: the made-up project, with the real dev and ino of the folders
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
  writeFileSync(join(pinsDir, 'guard-pub.pem'), keys.publicKey.export({ type: 'spki', format: 'pem' }));
  writeFileSync(join(root, 'guard-key.pem'), keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  return { root, s, g, gh, inbox, outbox, work, ledger, pinsDir, keys, c0, clock: { t: 5000 }, logs: [] };
}

function opts(w: World, extra: Partial<DaemonOptions> = {}): DaemonOptions {
  return {
    pins: loadPins(w.pinsDir, { strict: false }),
    key: w.keys.privateKey,
    pubs: [w.keys.publicKey],
    ledgerPath: w.ledger,
    guardRepo: w.g,
    now: () => w.clock.t,
    tokenFn: async () => 'test-token',
    log: (l) => w.logs.push(l),
    ...extra,
  };
}
const start = (w: World, extra: Partial<DaemonOptions> = {}): DaemonContext => createDaemon(opts(w, extra));
async function pass(d: DaemonContext, w: World, advance = 1000, reason: 'tick' | 'event' = 'tick') {
  w.clock.t += advance;
  await runOnce(d, reason);
  await idle(d);
}

/** A commit on branch `work` of the sessions' repository, on top of `from`; main is left alone. */
function branchCommit(w: World, from: string, tag: string): string {
  git(w.s, 'checkout', '-q', '-B', 'work', from);
  writeFileSync(join(w.s, `${tag}.txt`), tag);
  git(w.s, 'add', `${tag}.txt`);
  git(w.s, 'commit', '-q', '-m', tag);
  const c = git(w.s, 'rev-parse', 'HEAD');
  git(w.s, 'checkout', '-q', 'main');
  return c;
}

/** Puts a request and its bundle in the inbox, on top of `old`. Returns the new commit. */
function ask(w: World, old: string, tag: string): string {
  const nw = branchCommit(w, old, tag);
  git(w.s, 'bundle', 'create', join(w.inbox, `${tag}.bundle`), 'work', `^${old}`);
  writeFileSync(join(w.inbox, `${tag}.json`), JSON.stringify({ kind: 'landing', old, new: nw }));
  return nw;
}

const statusNames = (w: World) =>
  readdirSync(w.outbox)
    .filter((n) => /^status-\d+\.json$/.test(n))
    .sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]));
function latest(w: World): unknown[] {
  const names = statusNames(w);
  const f = JSON.parse(readFileSync(join(w.outbox, names[names.length - 1]!), 'utf8')) as { line: unknown[]; sig: string };
  expect(Object.keys(f).sort()).toEqual(['line', 'sig']);
  expect(verifyBytes(w.keys.publicKey, f.line, f.sig)).toBe(true);
  return f.line;
}
// ['guard-status', project, time, state, head, seq, seen, signs, excursions, githubBehind]
const STATE = 3;
const HEAD = 4;
const SEQ = 5;
const SEEN = 6;
const SIGNS = 7;
const EXC = 8;
const BEHIND = 9;

const refusal = (w: World, nw: string) => {
  const f = JSON.parse(readFileSync(join(w.outbox, `refused-${nw}.json`), 'utf8')) as { line: unknown[]; sig: string };
  expect(verifyBytes(w.keys.publicKey, f.line, f.sig)).toBe(true);
  return f.line;
};
const chain = (w: World, pubs = [w.keys.publicKey]) => {
  const c = readChain(w.ledger, pubs);
  if (!c.ok) throw new Error(c.why);
  return c.lines;
};
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

describe('a landing end to end, in test mode', () => {
  test('a request and bundle are signed, and once main is moved the status is ok and the copy has main', async () => {
    const w = world();
    const d = start(w);
    await pass(d, w);
    expect(latest(w)[STATE]).toBe('ok');
    const c1 = ask(w, w.c0, 'r1');
    await pass(d, w, 1000, 'event');
    const f = JSON.parse(readFileSync(join(w.outbox, `signed-${c1}.json`), 'utf8')) as { line: unknown[]; sig: string };
    expect(f.line).toEqual(['guard-signed', 'acme-shop', 1, w.c0, c1]);
    expect(verifyBytes(w.keys.publicKey, f.line, f.sig)).toBe(true);
    expect(readdirSync(w.inbox)).toEqual([]);
    expect(readdirSync(w.work).filter((n) => n.startsWith('take-'))).toEqual([]);
    expect(latest(w)[STATE]).toBe('behind');
    git(w.s, 'update-ref', 'refs/heads/main', c1);
    await pass(d, w);
    const st = latest(w);
    expect(st.slice(HEAD, BEHIND + 1)).toEqual([c1, 1, c1, [], 0, 0]);
    expect(st[STATE]).toBe('ok');
    expect(git(w.gh, 'rev-parse', 'refs/heads/main')).toBe(c1);
    expect(readFileSync(join(w.outbox, 'ledger.jsonl'), 'utf8')).toBe(readFileSync(w.ledger, 'utf8'));
    expect(w.logs).toEqual([]);
  });

  test('a hand commit on main is an alarm with one excursion, and the next request is refused', async () => {
    const w = world();
    const d = start(w);
    await pass(d, w);
    writeFileSync(join(w.s, 'hand.txt'), 'x');
    git(w.s, 'add', 'hand.txt');
    git(w.s, 'commit', '-q', '-m', 'by hand');
    await pass(d, w);
    expect(latest(w)[STATE]).toBe('alarm');
    expect(latest(w)[EXC]).toBe(1);
    const c2 = ask(w, w.c0, 'r2');
    await pass(d, w);
    expect(refusal(w, c2)).toEqual(['guard-refused', 'acme-shop', w.c0, c2, 'alarm']);
    expect(existsSync(join(w.outbox, `signed-${c2}.json`))).toBe(false);
    expect(chain(w)).toHaveLength(1);
    await pass(d, w);
    expect(latest(w)[EXC]).toBe(1);
  });

  test('a status line is written every 60 s and at once on a change, and only then', async () => {
    const w = world();
    const d = start(w);
    await pass(d, w);
    await pass(d, w, 10_000);
    expect(statusNames(w)).toHaveLength(1);
    await pass(d, w, 50_000);
    expect(statusNames(w)).toHaveLength(2);
    writeFileSync(join(w.s, 'hand.txt'), 'x');
    git(w.s, 'add', 'hand.txt');
    git(w.s, 'commit', '-q', '-m', 'by hand');
    await pass(d, w, 1000);
    expect(statusNames(w)).toHaveLength(3);
    expect(latest(w)[STATE]).toBe('alarm');
  });
});

describe('a ledger that cannot be read', () => {
  test('a torn ledger writes nothing, and the inbox is not touched', async () => {
    const w = world();
    writeFileSync(w.ledger, readFileSync(w.ledger, 'utf8') + '{"line":["guard-led');
    const bytes = readFileSync(w.ledger);
    const d = start(w);
    ask(w, w.c0, 'r1');
    await pass(d, w);
    await pass(d, w);
    expect(readdirSync(w.outbox)).toEqual([]);
    expect(existsSync(join(w.work, 'watch.json'))).toBe(false);
    expect(readFileSync(w.ledger).equals(bytes)).toBe(true);
    expect(readdirSync(w.inbox).sort()).toEqual(['r1.bundle', 'r1.json']);
    expect(w.logs).toHaveLength(1);
  });

  test('a missing ledger is never created, and nothing is written', async () => {
    const w = world();
    rmSync(w.ledger);
    const d = start(w);
    await pass(d, w);
    await pass(d, w);
    expect(existsSync(w.ledger)).toBe(false);
    expect(readdirSync(w.outbox)).toEqual([]);
    expect(readdirSync(w.work)).toEqual([]);
    expect(w.logs).toHaveLength(1);
  });

  test('it starts the moment the ledger is readable again', async () => {
    const w = world();
    const good = readFileSync(w.ledger);
    writeFileSync(w.ledger, good.subarray(0, good.length - 5));
    const d = start(w);
    await pass(d, w);
    expect(statusNames(w)).toEqual([]);
    writeFileSync(w.ledger, good);
    await pass(d, w);
    expect(latest(w)[STATE]).toBe('ok');
  });
});

describe('the inbox', () => {
  test('an inbox swapped for a symlink to the guard root changes nothing in it, and raises inbox-moved', async () => {
    const w = world();
    const d = start(w);
    await pass(d, w);
    writeFileSync(join(w.root, 'decoy.json'), '{}');
    writeFileSync(join(w.root, 'decoy.bundle'), 'x');
    const snapshot = () =>
      readdirSync(w.root)
        .filter((n) => !['outbox', 'work', 'inbox', 'inbox.real'].includes(n))
        .sort()
        .map((n) => [n, statSync(join(w.root, n)).isFile() ? sha(readFileSync(join(w.root, n))) : 'dir']);
    const before = snapshot();
    renameSync(w.inbox, `${w.inbox}.real`);
    symlinkSync(w.root, w.inbox);
    await pass(d, w);
    expect(snapshot()).toEqual(before);
    const st = latest(w);
    expect(st[STATE]).toBe('alarm');
    expect(st[SIGNS]).toEqual(['inbox-moved']);
    expect(st[EXC]).toBe(1);
    // it stays raised on the next pass
    await pass(d, w);
    expect(latest(w)[SIGNS]).toEqual(['inbox-moved']);
  });

  test('a file that moves while it is taken is an alarm', async () => {
    const w = world();
    const d = start(w, { takeFile: () => ({ ok: false, reason: 'moved' }) });
    ask(w, w.c0, 'r1');
    await pass(d, w);
    expect(latest(w)[STATE]).toBe('alarm');
    expect(latest(w)[SIGNS]).toEqual(['inbox-moved']);
    expect(readdirSync(w.inbox).sort()).toEqual(['r1.bundle', 'r1.json']);
  });

  test('takes a request under 64 KiB and its bundle under 256 MiB', async () => {
    const w = world();
    const calls: [string, number][] = [];
    const d = start(w, {
      takeFile: (dir, expect, name, into, cap, o) => {
        calls.push([name, cap]);
        return takeFile(dir, expect, name, into, cap, o);
      },
    });
    ask(w, w.c0, 'r1');
    await pass(d, w);
    expect(calls).toEqual([
      ['r1.json', 64 * 1024],
      ['r1.bundle', 256 * 1024 * 1024],
    ]);
  });

  test('a request without its bundle waits 10 s of the clock, then is refused as bad-request', async () => {
    const w = world();
    const d = start(w);
    const nw = 'b'.repeat(40);
    writeFileSync(join(w.inbox, 'r1.json'), JSON.stringify({ kind: 'landing', old: w.c0, new: nw }));
    await pass(d, w);
    expect(readdirSync(w.inbox)).toEqual(['r1.json']);
    expect(existsSync(join(w.outbox, `refused-${nw}.json`))).toBe(false);
    await pass(d, w, 5000);
    expect(readdirSync(w.inbox)).toEqual(['r1.json']);
    await pass(d, w, 5000);
    expect(refusal(w, nw)).toEqual(['guard-refused', 'acme-shop', w.c0, nw, 'bad-request']);
    expect(readdirSync(w.inbox)).toEqual([]);
    expect(chain(w)).toHaveLength(1);
  });

  test('a throw from takeFile for the working folder is rethrown by runOnce', async () => {
    const w = world();
    const d = start(w, {
      takeFile: () => {
        throw new GuardCwdLost('lost');
      },
    });
    ask(w, w.c0, 'r1');
    await expect(runOnce(d)).rejects.toBeInstanceOf(GuardCwdLost);
  });
});

describe('the watch state on disk', () => {
  test('a restart keeps the excursions', async () => {
    const w = world();
    const d1 = start(w);
    await pass(d1, w);
    writeFileSync(join(w.s, 'hand.txt'), 'x');
    git(w.s, 'add', 'hand.txt');
    git(w.s, 'commit', '-q', '-m', 'by hand');
    await pass(d1, w);
    expect(latest(w)[EXC]).toBe(1);
    git(w.s, 'update-ref', 'refs/heads/main', w.c0);
    const d2 = start(w);
    await pass(d2, w);
    expect(latest(w)[STATE]).toBe('ok');
    expect(latest(w)[EXC]).toBe(1);
    expect(JSON.parse(readFileSync(join(w.work, 'watch.json'), 'utf8'))).toEqual({ excursions: 1, inAlarm: false, behindUsed: [-1], githubBehind: 0 });
  });

  test('a restart within the window cannot grant a second behind', async () => {
    const w = world();
    const d1 = start(w);
    await pass(d1, w);
    const c1 = ask(w, w.c0, 'r1');
    await pass(d1, w);
    expect(latest(w)[STATE]).toBe('behind');
    git(w.s, 'update-ref', 'refs/heads/main', c1);
    await pass(d1, w);
    expect(latest(w)[STATE]).toBe('ok');
    expect((JSON.parse(readFileSync(join(w.work, 'watch.json'), 'utf8')) as { behindUsed: number[] }).behindUsed).toEqual([-2]);
    const d2 = start(w);
    git(w.s, 'update-ref', 'refs/heads/main', w.c0);
    await pass(d2, w);
    expect(latest(w)[STATE]).toBe('alarm');
    expect(latest(w)[EXC]).toBe(1);
  });

  test('a restart inside an open window is still behind, and only until the window ends', async () => {
    const w = world();
    const d1 = start(w);
    await pass(d1, w);
    ask(w, w.c0, 'r1');
    await pass(d1, w);
    expect(latest(w)[STATE]).toBe('behind');
    const d2 = start(w);
    await pass(d2, w, 1000);
    expect(latest(w)[STATE]).toBe('behind');
    await pass(d2, w, 61_000);
    expect(latest(w)[STATE]).toBe('alarm');
  });

  test('a file that is corrupt starts in alarm with one more excursion', async () => {
    const w = world();
    writeFileSync(join(w.work, 'watch.json'), '{nope');
    expect(loadWatch(w.work)).toEqual({ excursions: 1, inAlarm: true, behindUsed: new Set(), githubBehind: 0 });
    writeFileSync(join(w.work, 'watch.json'), JSON.stringify({ excursions: 4, extra: true }));
    expect(loadWatch(w.work)).toMatchObject({ excursions: 5, inAlarm: true });
    writeFileSync(join(w.work, 'watch.json'), '{nope');
    const d = start(w);
    await pass(d, w);
    expect(latest(w)[EXC]).toBe(1);
    expect(JSON.parse(readFileSync(join(w.work, 'watch.json'), 'utf8')).excursions).toBe(1);
  });

  test('a missing file is a first start', () => {
    const w = world();
    expect(loadWatch(w.work)).toEqual({ excursions: 0, inAlarm: false, behindUsed: new Set(), githubBehind: 0 });
  });
});

describe('start-up', () => {
  const landed = async (w: World) => {
    const d = start(w);
    await pass(d, w);
    const c1 = ask(w, w.c0, 'r1');
    await pass(d, w);
    return c1;
  };

  test('main of the guard repository ahead of the ledger head is put back', async () => {
    const w = world();
    git(w.s, 'checkout', '-q', '-B', 'extra', w.c0);
    writeFileSync(join(w.s, 'e.txt'), 'e');
    git(w.s, 'add', 'e.txt');
    git(w.s, 'commit', '-q', '-m', 'e');
    git(w.s, 'checkout', '-q', 'main');
    git(w.g, 'fetch', '-q', w.s, '+extra:refs/heads/main');
    expect(git(w.g, 'rev-parse', 'refs/heads/main')).not.toBe(w.c0);
    await pass(start(w), w);
    expect(git(w.g, 'rev-parse', 'refs/heads/main')).toBe(w.c0);
    expect(chain(w)).toHaveLength(1);
    expect(latest(w)[STATE]).toBe('ok');
  });

  test('a missing main of the guard repository is made at the ledger head', async () => {
    const w = world();
    git(w.g, 'update-ref', '-d', 'refs/heads/main');
    await pass(start(w), w);
    expect(git(w.g, 'rev-parse', 'refs/heads/main')).toBe(w.c0);
  });

  test('a head commit the guard repository does not have is an alarm, and nothing is appended', async () => {
    const w = world();
    const c1 = branchCommit(w, w.c0, 'r1');
    appendLine(w.ledger, w.keys.privateKey, { seq: 1, prev: headOf(chain(w)), project: 'acme-shop', kind: 'landing', old: w.c0, new: c1, ids: [], time: 2000 });
    const bytes = readFileSync(w.ledger);
    git(w.s, 'update-ref', 'refs/heads/main', c1);
    const d = start(w);
    await pass(d, w);
    expect(git(w.g, 'rev-parse', 'refs/heads/main')).toBe(w.c0);
    expect(latest(w)[STATE]).toBe('alarm');
    expect(latest(w)[EXC]).toBe(1);
    const c2 = ask(w, c1, 'r2');
    await pass(d, w);
    expect(refusal(w, c2)[4]).toBe('alarm');
    await pass(d, w);
    expect(latest(w)[STATE]).toBe('alarm');
    expect(readFileSync(w.ledger).equals(bytes)).toBe(true);
  });

  test('temporary refs, throwaway repositories, taken files and temporary outbox files are deleted', async () => {
    const w = world();
    git(w.g, 'update-ref', 'refs/guard-tmp/aaa', w.c0);
    mkdirSync(join(w.work, 'throwaway-x.git'));
    writeFileSync(join(w.work, 'take-x'), 'x');
    writeFileSync(join(w.outbox, '.tmp-x'), 'x');
    writeFileSync(join(w.work, 'keep-me'), 'x');
    await pass(start(w), w);
    expect(git(w.g, 'for-each-ref', 'refs/guard-tmp/')).toBe('');
    expect(existsSync(join(w.work, 'throwaway-x.git'))).toBe(false);
    expect(existsSync(join(w.work, 'take-x'))).toBe(false);
    expect(existsSync(join(w.outbox, '.tmp-x'))).toBe(false);
    expect(existsSync(join(w.work, 'keep-me'))).toBe(true);
  });

  test('a missing signature for a head that is a landing is written; one that is there is left', async () => {
    const w = world();
    const c1 = await landed(w);
    const file = join(w.outbox, `signed-${c1}.json`);
    const first = readFileSync(file, 'utf8');
    await pass(start(w), w);
    expect(readFileSync(file, 'utf8')).toBe(first);
    rmSync(file);
    await pass(start(w), w);
    const f = JSON.parse(readFileSync(file, 'utf8')) as { line: unknown[]; sig: string };
    expect(f.line).toEqual(['guard-signed', 'acme-shop', 1, w.c0, c1]);
    expect(verifyBytes(w.keys.publicKey, f.line, f.sig)).toBe(true);
  });
});

describe('the key', () => {
  const rotate = (w: World, k2: ReturnType<typeof testKeyPair>) =>
    appendLine(w.ledger, w.keys.privateKey, { seq: 1, prev: headOf(chain(w)), project: 'acme-shop', kind: 'key', old: fingerprint(w.keys.publicKey), new: fingerprint(k2.publicKey), ids: [], time: 2000 });

  test('a key that is not the one in force refuses to start', () => {
    const w = world();
    const k2 = testKeyPair();
    rotate(w, k2);
    const pubs = [w.keys.publicKey, k2.publicKey];
    expect(() => start(w, { key: w.keys.privateKey, pubs })).toThrow(/key in force/);
    expect(() => start(w, { key: k2.privateKey, pubs })).not.toThrow();
  });

  test('a key that is not among the public keys refuses to start', () => {
    const w = world();
    expect(() => start(w, { key: testKeyPair().privateKey })).toThrow(/public keys/);
  });

  test('a mismatch found when the ledger becomes readable stops the pass', async () => {
    const w = world();
    const k2 = testKeyPair();
    const pubs = [w.keys.publicKey, k2.publicKey];
    const good = readFileSync(w.ledger);
    rmSync(w.ledger);
    const d = start(w, { pubs });
    writeFileSync(w.ledger, good);
    rotate(w, k2);
    await expect(runOnce(d)).rejects.toThrow(/key in force/);
    expect(readdirSync(w.outbox)).toEqual([]);
  });

  test('signs with the key in force, and the status seq and head can come from different lines', async () => {
    const w = world();
    const k2 = testKeyPair();
    rotate(w, k2);
    const w2 = { ...w, keys: k2 };
    const d = start(w, { key: k2.privateKey, pubs: [w.keys.publicKey, k2.publicKey] });
    await pass(d, w);
    const f = JSON.parse(readFileSync(join(w.outbox, statusNames(w)[0]!), 'utf8')) as { line: unknown[]; sig: string };
    expect(verifyBytes(k2.publicKey, f.line, f.sig)).toBe(true);
    expect(f.line[SEQ]).toBe(1);
    expect(f.line[HEAD]).toBe(w.c0);
    const c1 = ask(w, w.c0, 'r1');
    await pass(d, w);
    const s = JSON.parse(readFileSync(join(w.outbox, `signed-${c1}.json`), 'utf8')) as { line: unknown[]; sig: string };
    expect(s.line).toEqual(['guard-signed', 'acme-shop', 2, w.c0, c1]);
    expect(verifyBytes(w2.keys.publicKey, s.line, s.sig)).toBe(true);
    expect(chain(w, [w.keys.publicKey, k2.publicKey])).toHaveLength(3);
  });
});

describe('the outbox', () => {
  test('keeps only the latest statuses', async () => {
    const w = world();
    const d = start(w, { statusKeep: 3 });
    for (let i = 0; i < 8; i++) await pass(d, w, 61_000);
    const names = statusNames(w);
    expect(names).toHaveLength(3);
    expect(names).toEqual([`status-${5000 + 61_000 * 6}.json`, `status-${5000 + 61_000 * 7}.json`, `status-${5000 + 61_000 * 8}.json`]);
  });

  test('defaults to 1440', async () => {
    const w = world();
    const d = start(w);
    expect(d.statusKeep).toBe(1440);
  });
});

describe('the copy', () => {
  test('a push that throws does not stop signing', async () => {
    const w = world();
    const push = async (): Promise<CopyResult> => {
      throw new Error('boom');
    };
    const d = start(w, { push });
    const c1 = ask(w, w.c0, 'r1');
    await pass(d, w);
    expect(existsSync(join(w.outbox, `signed-${c1}.json`))).toBe(true);
    expect(w.logs.some((l) => /copy/.test(l) && /boom/.test(l))).toBe(true);
    git(w.s, 'update-ref', 'refs/heads/main', c1);
    await pass(d, w);
    const c2 = ask(w, c1, 'r2');
    await pass(d, w);
    expect(existsSync(join(w.outbox, `signed-${c2}.json`))).toBe(true);
    expect(chain(w)).toHaveLength(3);
  });

  test('at most one push is in flight, and a slow one does not hold up a landing', async () => {
    const w = world();
    let calls = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const push = async (): Promise<CopyResult> => {
      calls++;
      await gate;
      return { pushed: true, behind: 0 };
    };
    const d = start(w, { push });
    w.clock.t += 1000;
    await runOnce(d);
    const c1 = ask(w, w.c0, 'r1');
    w.clock.t += 1000;
    await runOnce(d, 'event');
    w.clock.t += 1000;
    await runOnce(d);
    expect(calls).toBe(1);
    expect(existsSync(join(w.outbox, `signed-${c1}.json`))).toBe(true);
    release();
    await idle(d);
    // the signature that came while the first push was in flight is followed by one more
    expect(calls).toBe(2);
  });

  test('githubBehind follows the push, and is kept', async () => {
    const w = world();
    let behind = 2;
    const d = start(w, { push: async () => ({ pushed: false, behind, error: 'push-failed' }) });
    await pass(d, w);
    expect(latest(w)[BEHIND]).toBe(2);
    expect(JSON.parse(readFileSync(join(w.work, 'watch.json'), 'utf8')).githubBehind).toBe(2);
    behind = 0;
    await pass(d, w);
    expect(latest(w)[BEHIND]).toBe(0);
  });
});

describe('the daemon and the command line', () => {
  test('the daemon source starts no process of its own and never uses a relative path', () => {
    for (const f of ['daemon.ts', 'cli.ts']) {
      const text = readFileSync(join(import.meta.dirname, f), 'utf8');
      expect(text, f).not.toMatch(/child_process/);
      expect(text, f).not.toMatch(/process\.cwd\(\)/);
    }
  });

  test('runs from the test root: it changes to / and signs a request it is given, then stops when aborted', async () => {
    const w = world();
    const ac = new AbortController();
    const logs: string[] = [];
    const done = main(['run', '--test-root', w.root], { signal: ac.signal, tickMs: 100, log: (l) => logs.push(l), now: () => Date.now() });
    running.push({ ac, done });
    const c1 = ask(w, w.c0, 'r1');
    const signed = join(w.outbox, `signed-${c1}.json`);
    for (let i = 0; i < 200 && !existsSync(signed); i++) await new Promise((r) => setTimeout(r, 50));
    expect(existsSync(signed)).toBe(true);
    expect(process.cwd()).toBe('/');
    ac.abort();
    expect(await done).toBe(0);
    expect(git(w.gh, 'rev-parse', 'refs/heads/main')).toBe(c1);
    // where the sandbox allows no file watching, the tick alone still ran the pass
    expect(logs.filter((l) => !/watch/.test(l))).toEqual([]);
  });

  test('runForever stops on abort and closes its watchers', async () => {
    const w = world();
    const d = start(w, { tickMs: 20 });
    const ac = new AbortController();
    const done = runForever(d, ac.signal);
    running.push({ ac, done });
    await new Promise((r) => setTimeout(r, 150));
    expect(statusNames(w).length).toBeGreaterThan(0);
    ac.abort();
    await done;
    const count = statusNames(w).length;
    writeFileSync(join(w.inbox, 'late.txt'), 'x');
    await new Promise((r) => setTimeout(r, 100));
    expect(statusNames(w)).toHaveLength(count);
  });

  test('exits with a non-zero code after one line when the working folder is lost', async () => {
    const w = world();
    const logs: string[] = [];
    ask(w, w.c0, 'r1');
    const code = await main(['run', '--test-root', w.root], {
      takeFile: () => {
        throw new GuardCwdLost('lost');
      },
      log: (l) => logs.push(l),
      tickMs: 50,
    });
    expect(code).not.toBe(0);
    expect(logs).toHaveLength(1);
  });

  test('refuses relative paths, unknown flags, and both modes at once', async () => {
    const w = world();
    const logs: string[] = [];
    const log = (l: string) => logs.push(l);
    expect(await main([], { log })).toBe(2);
    expect(await main(['run', '--test-root', 'sessions'], { log })).toBe(2);
    expect(await main(['run', '--pins', 'pins'], { log })).toBe(2);
    expect(await main(['run', '--test-root', w.root, '--pins', w.pinsDir], { log })).toBe(2);
    expect(await main(['run', '--nope', w.root], { log })).toBe(2);
    expect(logs.length).toBeGreaterThan(0);
  });

  test('--pins is strict: pins that root does not own are refused', async () => {
    const w = world();
    const logs: string[] = [];
    expect(await main(['run', '--pins', w.pinsDir], { log: (l) => logs.push(l) })).toBe(1);
    expect(logs.join('\n')).toMatch(/pins/);
  });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function fakeWatch() {
  const listeners: (() => void)[] = [];
  const paths: string[] = [];
  let closed = 0;
  const watch = ((p: string, _o: unknown, l: () => void) => {
    paths.push(p);
    listeners.push(l);
    return {
      on() {
        return this;
      },
      close() {
        closed++;
      },
    };
  }) as unknown as DaemonOptions['watch'];
  return { watch, listeners, paths, closed: () => closed };
}
const hand = (w: World) => {
  writeFileSync(join(w.s, 'hand.txt'), 'x');
  git(w.s, 'add', 'hand.txt');
  git(w.s, 'commit', '-q', '-m', 'by hand');
};

describe('stopping at once', () => {
  test('runForever keeps one abort listener however many waits there are', async () => {
    const w = world();
    let calls = 0;
    const fw = fakeWatch();
    const d = start(w, {
      tickMs: 1,
      watch: fw.watch,
      push: async () => {
        calls++;
        return { pushed: true, behind: 0 };
      },
    });
    const ac = new AbortController();
    const done = runForever(d, ac.signal);
    running.push({ ac, done });
    for (let i = 0; i < 600 && calls < 100; i++) await sleep(20);
    expect(calls).toBeGreaterThanOrEqual(100);
    expect(getEventListeners(ac.signal, 'abort').length).toBeLessThanOrEqual(1);
    ac.abort();
    await done;
    expect(fw.closed()).toBe(3);
  }, 30_000);

  test('GuardCwdLost ends runForever at once, without waiting for a push', async () => {
    const w = world();
    let lost = false;
    const fw = fakeWatch();
    const d = start(w, {
      tickMs: 20,
      watch: fw.watch,
      push: () => new Promise<CopyResult>(() => undefined),
      takeFile: (...a) => {
        if (lost) throw new GuardCwdLost('lost');
        return takeFile(...a);
      },
    });
    const ac = new AbortController();
    const done = runForever(d, ac.signal);
    running.push({ ac, done });
    await sleep(100);
    lost = true;
    ask(w, w.c0, 'r1');
    const r = await Promise.race([done.then(() => 'resolved', (e: unknown) => e), sleep(3000).then(() => 'timeout')]);
    expect(r).toBeInstanceOf(GuardCwdLost);
  });

  test('a key line that appears after start-up is fatal', async () => {
    const w = world();
    const k2 = testKeyPair();
    const d = start(w, { pubs: [w.keys.publicKey, k2.publicKey] });
    await pass(d, w);
    appendLine(w.ledger, w.keys.privateKey, { seq: 1, prev: headOf(chain(w)), project: 'acme-shop', kind: 'key', old: fingerprint(w.keys.publicKey), new: fingerprint(k2.publicKey), ids: [], time: 2000 });
    await expect(runOnce(d)).rejects.toBeInstanceOf(GuardFatal);
    const ac = new AbortController();
    await expect(runForever(d, ac.signal)).rejects.toBeInstanceOf(GuardFatal);
  });

  test('the first public key must be the pinned one', () => {
    const w = world();
    const k2 = testKeyPair();
    expect(() => start(w, { key: k2.privateKey, pubs: [k2.publicKey, w.keys.publicKey] })).toThrow(/install key/);
  });

  test('the command line changes to / before anything else', async () => {
    const w = world();
    process.chdir(w.root);
    await main([], { log: () => undefined });
    expect(process.cwd()).toBe('/');
  });
});

describe('the event path', () => {
  test('an event from a watcher makes a pass, after a debounce of 250 ms', async () => {
    const w = world();
    const fw = fakeWatch();
    const d = start(w, { tickMs: 60_000, watch: fw.watch });
    const ac = new AbortController();
    const done = runForever(d, ac.signal);
    running.push({ ac, done });
    await sleep(300);
    expect(fw.paths).toEqual([join(w.s, '.git', 'refs', 'heads'), join(w.s, '.git'), w.inbox]);
    const c1 = ask(w, w.c0, 'r1');
    for (const l of fw.listeners) l();
    await sleep(100);
    expect(existsSync(join(w.outbox, `signed-${c1}.json`))).toBe(false);
    for (let i = 0; i < 100 && !existsSync(join(w.outbox, `signed-${c1}.json`)); i++) await sleep(50);
    expect(existsSync(join(w.outbox, `signed-${c1}.json`))).toBe(true);
  }, 20_000);
});

describe('the copy is a matched pair', () => {
  // that the pushed main equals the snapshot is tested in copy.test.ts
  test('a push completion that cannot read the ledger writes nothing', async () => {
    const w = world();
    const d = start(w, {
      push: async () => {
        writeFileSync(w.ledger, readFileSync(w.ledger, 'utf8') + '{torn');
        return { pushed: false, behind: 3, error: 'push-failed' };
      },
    });
    await pass(d, w);
    expect(statusNames(w)).toHaveLength(1);
    expect(latest(w)[BEHIND]).toBe(0);
  });
});

describe('the watch state and the alarms', () => {
  test('a corrupt file closes the window and takes the highest excursions of a verifiable status, plus one', async () => {
    const w = world();
    const good = ['guard-status', 'acme-shop', 4000, 'ok', w.c0, 0, w.c0, [], 7, 0];
    writeFileSync(join(w.outbox, 'status-4000.json'), JSON.stringify({ line: good, sig: signBytes(w.keys.privateKey, good) }));
    const bad = ['guard-status', 'acme-shop', 4500, 'ok', w.c0, 0, w.c0, [], 99, 0];
    writeFileSync(join(w.outbox, 'status-4500.json'), JSON.stringify({ line: bad, sig: signBytes(testKeyPair().privateKey, bad) }));
    writeFileSync(join(w.work, 'watch.json'), JSON.stringify({ excursions: 2, inAlarm: false }));
    const d = start(w);
    await pass(d, w);
    expect(latest(w)[EXC]).toBe(8);
    expect((JSON.parse(readFileSync(join(w.work, 'watch.json'), 'utf8')) as { behindUsed: number[] }).behindUsed).toEqual([-1]);
  });

  test('an inbox that is only missing is an alarm for that pass, and not latched', async () => {
    const w = world();
    const d = start(w);
    await pass(d, w);
    renameSync(w.inbox, `${w.inbox}.away`);
    await pass(d, w);
    expect(latest(w)[STATE]).toBe('alarm');
    expect(latest(w)[SIGNS]).toEqual(['inbox-moved']);
    renameSync(`${w.inbox}.away`, w.inbox);
    await pass(d, w);
    expect(latest(w)[STATE]).toBe('ok');
    expect(latest(w)[SIGNS]).toEqual([]);
    expect(latest(w)[EXC]).toBe(1);
  });

  test('a watch state that cannot be saved refuses landings with io', async () => {
    const w = world();
    mkdirSync(join(w.work, 'watch.json'));
    const d = start(w);
    const c1 = ask(w, w.c0, 'r1');
    await pass(d, w);
    expect(refusal(w, c1)[4]).toBe('io');
    expect(existsSync(join(w.outbox, `signed-${c1}.json`))).toBe(false);
    expect(chain(w)).toHaveLength(1);
  });

  test('a fresh reading is judged before each landing', async () => {
    const w = world();
    let first = true;
    const d = start(w, {
      takeFile: (...a) => {
        const r = takeFile(...a);
        if (first && a[2] === 'r1.bundle') {
          first = false;
          hand(w);
        }
        return r;
      },
    });
    await pass(d, w);
    const c1 = ask(w, w.c0, 'r1');
    await pass(d, w);
    expect(refusal(w, c1)[4]).toBe('alarm');
    expect(chain(w)).toHaveLength(1);
  });

  test('the guard main is put back after an io refusal', async () => {
    const w = world();
    const d = start(w);
    await pass(d, w);
    git(w.s, 'checkout', '-q', '-B', 'extra', w.c0);
    writeFileSync(join(w.s, 'e.txt'), 'e');
    git(w.s, 'add', 'e.txt');
    git(w.s, 'commit', '-q', '-m', 'e');
    git(w.s, 'checkout', '-q', 'main');
    git(w.g, 'fetch', '-q', w.s, '+extra:refs/heads/main');
    const c1 = ask(w, w.c0, 'r1');
    await pass(d, w);
    expect(refusal(w, c1)[4]).toBe('io');
    expect(git(w.g, 'rev-parse', 'refs/heads/main')).toBe(w.c0);
  });

  test('a second ledger read that fails writes nothing', async () => {
    const w = world();
    const d = start(w, {
      takeFile: () => {
        writeFileSync(w.ledger, readFileSync(w.ledger, 'utf8') + '{torn');
        return { ok: false, reason: 'gone' };
      },
    });
    await pass(d, w);
    const count = statusNames(w).length;
    ask(w, w.c0, 'r1');
    await pass(d, w, 70_000);
    expect(statusNames(w)).toHaveLength(count);
  });

  test('start-up removes a stale refusal when it rewrites the signature', async () => {
    const w = world();
    const d = start(w);
    await pass(d, w);
    const c1 = ask(w, w.c0, 'r1');
    await pass(d, w);
    rmSync(join(w.outbox, `signed-${c1}.json`));
    writeFileSync(join(w.outbox, `refused-${c1}.json`), '{}');
    await pass(start(w), w);
    expect(existsSync(join(w.outbox, `signed-${c1}.json`))).toBe(true);
    expect(existsSync(join(w.outbox, `refused-${c1}.json`))).toBe(false);
  });
});

describe('bounds', () => {
  test('the list of skipped names follows the inbox', async () => {
    const w = world();
    const d = start(w, { takeFile: () => ({ ok: false, reason: 'too-big' }) });
    ask(w, w.c0, 'r1');
    await pass(d, w);
    expect(d.st.skipped.size).toBe(1);
    rmSync(join(w.inbox, 'r1.json'));
    rmSync(join(w.inbox, 'r1.bundle'));
    await pass(d, w);
    expect(d.st.skipped.size).toBe(0);
  });

  test('only the newest refused and signed files are kept', async () => {
    const w = world();
    const d = start(w, { statusKeep: 2 });
    await pass(d, w);
    for (let i = 0; i < 5; i++) {
      for (const k of ['refused', 'signed']) {
        const f = join(w.outbox, `${k}-${String(i).repeat(40)}.json`);
        writeFileSync(f, '{}');
        utimesSync(f, 1000 + i, 1000 + i);
      }
    }
    await pass(d, w);
    expect(readdirSync(w.outbox).filter((n) => n.startsWith('refused-')).sort()).toEqual([`refused-${'3'.repeat(40)}.json`, `refused-${'4'.repeat(40)}.json`]);
    expect(readdirSync(w.outbox).filter((n) => n.startsWith('signed-')).sort()).toEqual([`signed-${'3'.repeat(40)}.json`, `signed-${'4'.repeat(40)}.json`]);
  });
});

describe('the way back writes a returned line', () => {
  const notices = (w: World) => readdirSync(w.inbox).filter((n) => n.endsWith('.notice'));
  const returned = (w: World) => chain(w).filter((l) => l.kind === 'returned');
  const notice = (w: World, from: string, to: string, time: number) =>
    writeFileSync(join(w.inbox, `restore-${time}.notice`), JSON.stringify({ kind: 'restore', project: 'acme-shop', from, to, stray: null, time }));

  test('an alarm, then restore, then ok: exactly one returned line naming the stray hash, and no notice left', async () => {
    const w = world();
    const d = start(w);
    await pass(d, w);
    hand(w);
    const stray = git(w.s, 'rev-parse', 'HEAD');
    await pass(d, w);
    expect(latest(w)[STATE]).toBe('alarm');
    const r = restore(loadPins(w.pinsDir, { strict: false }));
    expect(r.ok).toBe(true);
    expect(notices(w)).toHaveLength(1);
    await pass(d, w, 1000, 'event');
    expect(latest(w)[STATE]).toBe('ok');
    expect(notices(w)).toEqual([]);
    const ret = returned(w);
    expect(ret).toHaveLength(1);
    expect(ret[0]).toMatchObject({ seq: 1, kind: 'returned', old: stray, new: w.c0, ids: [] });
    expect(latest(w)[SEQ]).toBe(1);
    expect(latest(w)[HEAD]).toBe(w.c0);
    await pass(d, w);
    await pass(d, w);
    expect(returned(w)).toHaveLength(1);
    expect(readdirSync(w.work).filter((n) => n.startsWith('take-'))).toEqual([]);
    // and the next landing goes on from the head
    const c1 = ask(w, w.c0, 'r1');
    await pass(d, w);
    expect(existsSync(join(w.outbox, `signed-${c1}.json`))).toBe(true);
  });

  test('ok after an alarm with no notice clears the alarm and writes no line', async () => {
    const w = world();
    const d = start(w);
    await pass(d, w);
    hand(w);
    await pass(d, w);
    git(w.s, 'reset', '-q', '--hard', w.c0);
    await pass(d, w);
    expect(latest(w)[STATE]).toBe('ok');
    expect(chain(w)).toHaveLength(1);
  });

  test('a notice that comes just after the ok is still recorded, once', async () => {
    const w = world();
    const d = start(w);
    await pass(d, w);
    hand(w);
    const stray = git(w.s, 'rev-parse', 'HEAD');
    await pass(d, w);
    git(w.s, 'reset', '-q', '--hard', w.c0);
    await pass(d, w);
    expect(chain(w)).toHaveLength(1);
    notice(w, stray, w.c0, 1);
    notice(w, stray, w.c0, 2);
    await pass(d, w, 1000, 'event');
    expect(returned(w)).toHaveLength(1);
    expect(notices(w)).toEqual([]);
  });

  test('a notice with no alarm is removed and logged, and writes no line', async () => {
    const w = world();
    const d = start(w);
    await pass(d, w);
    notice(w, w.c0, w.c0, 1);
    await pass(d, w, 1000, 'event');
    expect(notices(w)).toEqual([]);
    expect(chain(w)).toHaveLength(1);
    expect(w.logs.join('\n')).toMatch(/notice.*no alarm/);
  });

  test('a notice that names a hash the guard never saw, or another head, writes no line and is removed', async () => {
    const w = world();
    const d = start(w);
    await pass(d, w);
    hand(w);
    await pass(d, w);
    expect(latest(w)[STATE]).toBe('alarm');
    // the notices wait while the alarm stands
    notice(w, '9'.repeat(40), w.c0, 1);
    notice(w, w.c0, '8'.repeat(40), 2);
    writeFileSync(join(w.inbox, 'restore-3.notice'), 'not json');
    await pass(d, w);
    expect(notices(w)).toHaveLength(3);
    git(w.s, 'reset', '-q', '--hard', w.c0);
    await pass(d, w);
    expect(latest(w)[STATE]).toBe('ok');
    expect(notices(w)).toEqual([]);
    expect(chain(w)).toHaveLength(1);
  });

  test('a notice that is a symlink is not followed', async () => {
    const w = world();
    const d = start(w);
    await pass(d, w);
    const target = join(w.root, 'outside.txt');
    writeFileSync(target, 'keep');
    symlinkSync(target, join(w.inbox, 'restore-1.notice'));
    await pass(d, w, 1000, 'event');
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(chain(w)).toHaveLength(1);
  });
});
