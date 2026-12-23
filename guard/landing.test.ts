import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendLine, GENESIS_PREV, headOf, readChain, type LedgerLine } from './ledger.ts';
import { handleLanding, parseRequest, type LandingContext } from './landing.ts';
import type { Pins } from './pins.ts';
import { testKeyPair, verifyBytes } from './sign.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';
import { initialWatch } from './watch.ts';
import { DEV_TOOLS } from '../core/scripts/test/dev-tools.mjs';

afterEach(cleanTmp);

const IDENT = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.test' };
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('/usr/bin/git', args, {
    cwd,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: cwd, ...DEV_TOOLS, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...IDENT },
  }).trim();

type World = { dir: string; s: string; g: string; ctx: LandingContext; keys: ReturnType<typeof testKeyPair>; c0: string; ledger: string; outbox: string; req: string; bundle: string; clock: { t: number } };

function commit(s: string, file: string, msg: string): string {
  writeFileSync(join(s, file), msg);
  git(s, 'add', file);
  git(s, 'commit', '-q', '-m', msg);
  return git(s, 'rev-parse', 'HEAD');
}

function world(): World {
  const dir = makeTmp('landing');
  const s = join(dir, 'sessions');
  const g = join(dir, 'guard.git');
  const work = join(dir, 'work');
  const outbox = join(dir, 'outbox');
  for (const d of [s, work, outbox]) mkdirSync(d);
  git(s, 'init', '-q', '-b', 'main');
  git(s, 'config', 'gc.auto', '0');
  git(s, 'config', 'maintenance.auto', 'false');
  const c0 = commit(s, 'a.txt', 'zero');
  git(dir, 'init', '-q', '--bare', g);
  git(g, 'config', 'gc.auto', '0');
  git(g, 'config', 'maintenance.auto', 'false');
  git(g, 'fetch', '-q', s, 'main:refs/heads/main');
  const keys = testKeyPair();
  const ledger = join(dir, 'ledger.jsonl');
  const install: LedgerLine = { seq: 0, prev: GENESIS_PREV, project: 'acme-shop', kind: 'install', old: '', new: c0, ids: [], time: 1000 };
  appendLine(ledger, keys.privateKey, install);
  const clock = { t: 5000 };
  const ctx: LandingContext = {
    pins: { project: 'acme-shop' } as Pins,
    key: keys.privateKey,
    pubs: [keys.publicKey],
    ledgerPath: ledger,
    guardRepo: g,
    outbox,
    work,
    now: () => clock.t,
    watch: initialWatch(),
  };
  return { dir, s, g, ctx, keys, c0, ledger, outbox, req: join(dir, 'req.json'), bundle: join(dir, 'x.bundle'), clock };
}

const request = (w: World, old: string, nw: string) => writeFileSync(w.req, JSON.stringify({ kind: 'landing', old, new: nw }));
const refs = (w: World) => git(w.g, 'for-each-ref', '--format=%(refname)');
const lines = (w: World) => {
  const c = readChain(w.ledger, [w.keys.publicKey]);
  if (!c.ok) throw new Error(c.why);
  return c.lines;
};
const outboxFiles = (w: World) => readdirSync(w.outbox).sort();

function expectRefusal(w: World, nw: string, reason: string, old: string) {
  const f = JSON.parse(readFileSync(join(w.outbox, `refused-${nw}.json`), 'utf8'));
  expect(f.line).toEqual(['guard-refused', 'acme-shop', old, nw, reason]);
  expect(verifyBytes(w.keys.publicKey, f.line, f.sig)).toBe(true);
  expect(Object.keys(f).sort()).toEqual(['line', 'sig']);
  expect(existsSync(join(w.outbox, `signed-${nw}.json`))).toBe(false);
}

/** A commit c1 on top of c0 in the sessions' repository, its request, and a bundle with the prerequisite c0. */
function good(w: World) {
  const c1 = commit(w.s, 'b.txt', 'one');
  git(w.s, 'bundle', 'create', w.bundle, 'main', `^${w.c0}`);
  request(w, w.c0, c1);
  return c1;
}

test('a good landing signs, appends line seq + 1, and moves only the guard main', () => {
  const w = world();
  const c1 = good(w);
  const r = handleLanding(w.ctx, w.req, w.bundle);
  expect(r).toMatchObject({ signed: ['guard-signed', 'acme-shop', 1, w.c0, c1] });
  const l = lines(w);
  expect(l).toHaveLength(2);
  expect(l[1]).toMatchObject({ seq: 1, kind: 'landing', old: w.c0, new: c1, ids: [], time: 5000, prev: headOf(l.slice(0, 1)) });
  const f = JSON.parse(readFileSync(join(w.outbox, `signed-${c1}.json`), 'utf8'));
  expect(f.line).toEqual(['guard-signed', 'acme-shop', 1, w.c0, c1]);
  expect(verifyBytes(w.keys.publicKey, f.line, f.sig)).toBe(true);
  expect(git(w.g, 'rev-parse', 'refs/heads/main')).toBe(c1);
  expect(refs(w)).toBe('refs/heads/main');
  expect(outboxFiles(w)).toEqual([`signed-${c1}.json`]);
});

test('an old that is not the ledger head is refused, and nothing is written but the refusal', () => {
  const w = world();
  const c1 = commit(w.s, 'b.txt', 'one');
  const c2 = commit(w.s, 'c.txt', 'two');
  git(w.s, 'bundle', 'create', w.bundle, 'main', `^${c1}`);
  request(w, c1, c2);
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'not-head' });
  expectRefusal(w, c2, 'not-head', c1);
  expect(lines(w)).toHaveLength(1);
  expect(git(w.g, 'rev-parse', 'refs/heads/main')).toBe(w.c0);
});

test('a new that is already in the ledger is refused', () => {
  const w = world();
  const c1 = good(w);
  expect(handleLanding(w.ctx, w.req, w.bundle)).toMatchObject({ signed: expect.anything() });
  // head is now c1; ask to land c0 (the install line's new) on top of it
  request(w, c1, w.c0);
  expect(handleLanding(w.ctx, w.req, join(w.dir, 'missing.bundle'))).toEqual({ refused: 'already-signed' });
  expectRefusal(w, w.c0, 'already-signed', c1);
  expect(lines(w)).toHaveLength(2);
});

test('a new that does not descend from old is refused, and leaves no temporary ref', () => {
  const w = world();
  const c1 = commit(w.s, 'b.txt', 'one');
  git(w.g, 'fetch', '-q', w.s, 'main:refs/heads/main');
  appendLine(w.ledger, w.keys.privateKey, { seq: 1, prev: headOf(lines(w)), project: 'acme-shop', kind: 'landing', old: w.c0, new: c1, ids: [], time: 2000 });
  git(w.s, 'checkout', '-q', '-b', 'side', w.c0);
  const side = commit(w.s, 's.txt', 'side');
  git(w.s, 'bundle', 'create', w.bundle, 'side', `^${w.c0}`);
  // the header now claims the prerequisite the ledger head is; the pack itself is unchanged
  const b = readFileSync(w.bundle);
  writeFileSync(w.bundle, Buffer.from(b.toString('latin1').replace(`-${w.c0}`, `-${c1}`), 'latin1'));
  request(w, c1, side);
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'not-descendant' });
  expectRefusal(w, side, 'not-descendant', c1);
  expect(refs(w)).toBe('refs/heads/main');
  expect(git(w.g, 'rev-parse', 'refs/heads/main')).toBe(c1);
  expect(lines(w)).toHaveLength(2);
});

test('a bundle with other refs and commits signs only new, and the guard gains no other ref', () => {
  const w = world();
  git(w.s, 'checkout', '-q', '-b', 'other');
  const o1 = commit(w.s, 'o.txt', 'other one');
  git(w.s, 'tag', 'v1');
  git(w.s, 'checkout', '-q', 'main');
  const c1 = commit(w.s, 'b.txt', 'one');
  git(w.s, 'bundle', 'create', w.bundle, 'main', 'other', 'v1', `^${w.c0}`);
  request(w, w.c0, c1);
  expect(handleLanding(w.ctx, w.req, w.bundle)).toMatchObject({ signed: ['guard-signed', 'acme-shop', 1, w.c0, c1] });
  expect(refs(w)).toBe('refs/heads/main');
  expect(git(w.g, 'rev-parse', 'refs/heads/main')).toBe(c1);
  expect(lines(w)).toHaveLength(2);
  expect(outboxFiles(w)).toEqual([`signed-${c1}.json`]);
  expect(o1).not.toBe(c1);
});

test('a bundle whose prerequisite is not old is refused', () => {
  const w = world();
  const c1 = commit(w.s, 'b.txt', 'one');
  const c2 = commit(w.s, 'c.txt', 'two');
  git(w.g, 'fetch', '-q', w.s, 'main:refs/heads/main');
  appendLine(w.ledger, w.keys.privateKey, { seq: 1, prev: headOf(lines(w)), project: 'acme-shop', kind: 'landing', old: w.c0, new: c1, ids: [], time: 2000 });
  // the bundle holds c1 and c2 over c0, but the head is c1
  git(w.s, 'bundle', 'create', w.bundle, 'main', `^${w.c0}`);
  request(w, c1, c2);
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-bundle' });
  expectRefusal(w, c2, 'bad-bundle', c1);
});

test('a bundle with no prerequisite, or with two, is refused', () => {
  const w = world();
  const c1 = commit(w.s, 'b.txt', 'one');
  git(w.s, 'bundle', 'create', w.bundle, 'main');
  request(w, w.c0, c1);
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-bundle' });
  const b = readFileSync(w.bundle);
  const extra = Buffer.from(`-${'1'.repeat(40)} x\n`);
  const at = b.indexOf('\n') + 1;
  writeFileSync(w.bundle, Buffer.concat([b.subarray(0, at), Buffer.from(`-${w.c0} x\n`), extra, b.subarray(at)]));
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-bundle' });
  expect(lines(w)).toHaveLength(1);
});

/** c1 landed on c0; a piece branched from c0 is merged onto c1. Returns c1 and the merge. */
function mergeOfEarlierBranch(w: World): { c1: string; m: string; fork: string } {
  git(w.s, 'checkout', '-q', '-b', 'piece', w.c0);
  commit(w.s, 'p1.txt', 'p1');
  commit(w.s, 'p2.txt', 'p2');
  git(w.s, 'checkout', '-q', 'main');
  const c1 = commit(w.s, 'b.txt', 'one');
  git(w.g, 'fetch', '-q', w.s, 'main:refs/heads/main');
  appendLine(w.ledger, w.keys.privateKey, { seq: 1, prev: headOf(lines(w)), project: 'acme-shop', kind: 'landing', old: w.c0, new: c1, ids: [], time: 2000 });
  git(w.s, 'merge', '-q', '--no-ff', '--no-edit', 'piece');
  return { c1, m: git(w.s, 'rev-parse', 'HEAD'), fork: w.c0 };
}

test('a merge of a piece branched from an earlier main lands: the bundle lists old and the fork point', () => {
  const w = world();
  const { c1, m, fork } = mergeOfEarlierBranch(w);
  // the way the landing tool makes it; git refuses a bare hash as a bundle's tip ("empty bundle"), so new is named by a ref
  git(w.s, 'update-ref', 'refs/land/new', m);
  git(w.s, 'bundle', 'create', w.bundle, `${c1}..refs/land/new`);
  const listed = readFileSync(w.bundle)
    .toString('latin1')
    .split('\n\n')[0]!
    .split('\n')
    .filter((l) => l.startsWith('-'))
    .map((l) => l.slice(1, 41))
    .sort();
  expect(listed).toEqual([c1, fork].sort());
  request(w, c1, m);
  expect(handleLanding(w.ctx, w.req, w.bundle)).toMatchObject({ signed: ['guard-signed', 'acme-shop', 2, c1, m] });
  expect(git(w.g, 'rev-parse', 'refs/heads/main')).toBe(m);
  expect(lines(w)).toHaveLength(3);
});

test('a bundle with a further prerequisite that is not an ancestor of old is refused', () => {
  const w = world();
  const { c1 } = mergeOfEarlierBranch(w);
  // a side commit the guard repository holds, but which is not in old's history
  git(w.s, 'checkout', '-q', '-b', 'side', w.c0);
  const side = commit(w.s, 's.txt', 'side');
  git(w.g, 'fetch', '-q', w.s, 'side:refs/heads/side');
  git(w.s, 'checkout', '-q', 'main');
  git(w.s, 'merge', '-q', '--no-ff', '--no-edit', 'side');
  const m2 = git(w.s, 'rev-parse', 'HEAD');
  git(w.s, 'bundle', 'create', w.bundle, 'main', `^${c1}`, `^${side}`);
  expect(readFileSync(w.bundle).toString('latin1')).toContain(`-${side}`);
  request(w, c1, m2);
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-bundle' });
  expect(lines(w)).toHaveLength(2);
});

test('a bundle whose prerequisites leave out old is refused', () => {
  const w = world();
  const { c1, m, fork } = mergeOfEarlierBranch(w);
  git(w.s, 'bundle', 'create', w.bundle, 'main', `^${fork}`);
  request(w, c1, m);
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-bundle' });
  expect(lines(w)).toHaveLength(2);
});

test('a version 3 bundle is refused', () => {
  const w = world();
  const c1 = good(w);
  const b = readFileSync(w.bundle).toString('latin1').replace('# v2 git bundle', '# v3 git bundle');
  writeFileSync(w.bundle, Buffer.from(b, 'latin1'));
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-bundle' });
  expectRefusal(w, c1, 'bad-bundle', w.c0);
});

test('a corrupt bundle is refused', () => {
  const w = world();
  const c1 = good(w);
  const b = readFileSync(w.bundle);
  b.fill(0x41, b.length - 30);
  writeFileSync(w.bundle, b);
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-bundle' });
  expectRefusal(w, c1, 'bad-bundle', w.c0);
  expect(refs(w)).toBe('refs/heads/main');
  expect(lines(w)).toHaveLength(1);
});

test('a truncated bundle and a bundle with no tip for new are refused', () => {
  const w = world();
  const c1 = good(w);
  const b = readFileSync(w.bundle);
  writeFileSync(w.bundle, b.subarray(0, b.length - 40));
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-bundle' });
  git(w.s, 'bundle', 'create', w.bundle, 'main', `^${w.c0}`);
  const c2 = commit(w.s, 'c.txt', 'two');
  request(w, w.c0, c2);
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-bundle' });
  expect(c1).not.toBe(c2);
});

test('an alarm refuses with the alarm reason, before the request is looked at further', () => {
  const w = world();
  const c1 = good(w);
  w.ctx.watch.inAlarm = true;
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'alarm' });
  expectRefusal(w, c1, 'alarm', w.c0);
  expect(lines(w)).toHaveLength(1);
  expect(git(w.g, 'rev-parse', 'refs/heads/main')).toBe(w.c0);
});

test('a request over its cap is refused, and no file is written', () => {
  const w = world();
  const c1 = good(w);
  writeFileSync(w.req, JSON.stringify({ kind: 'landing', old: w.c0, new: c1 }) + ' '.repeat(64 * 1024));
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-request' });
  expect(outboxFiles(w)).toEqual([]);
  expect(lines(w)).toHaveLength(1);
});

test('a request that is a symlink, or is missing, is refused', () => {
  const w = world();
  const c1 = good(w);
  const real = join(w.dir, 'real.json');
  writeFileSync(real, JSON.stringify({ kind: 'landing', old: w.c0, new: c1 }));
  const link = join(w.dir, 'link.json');
  symlinkSync(real, link);
  expect(handleLanding(w.ctx, link, w.bundle)).toEqual({ refused: 'bad-request' });
  expect(handleLanding(w.ctx, join(w.dir, 'none.json'), w.bundle)).toEqual({ refused: 'bad-request' });
  expect(outboxFiles(w)).toEqual([]);
});

test('a bundle that is a symlink is refused', () => {
  const w = world();
  const c1 = good(w);
  const real = join(w.dir, 'real.bundle');
  writeFileSync(real, readFileSync(w.bundle));
  const link = join(w.dir, 'link.bundle');
  symlinkSync(real, link);
  expect(handleLanding(w.ctx, w.req, link)).toEqual({ refused: 'bad-bundle' });
  expectRefusal(w, c1, 'bad-bundle', w.c0);
  expect(lines(w)).toHaveLength(1);
});

test('a bad request that names a new commit gets a bad-request refusal file; one that does not, gets none', () => {
  const w = world();
  const c1 = good(w);
  writeFileSync(w.req, JSON.stringify({ kind: 'landing', old: w.c0, new: c1, message: 'hi' }));
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-request' });
  expectRefusal(w, c1, 'bad-request', w.c0);
  rmSync(join(w.outbox, `refused-${c1}.json`));
  writeFileSync(w.req, JSON.stringify({ kind: 'other', old: 'nothex', new: c1 }));
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-request' });
  expectRefusal(w, c1, 'bad-request', '');
  rmSync(join(w.outbox, `refused-${c1}.json`));
  writeFileSync(w.req, JSON.stringify({ kind: 'landing', old: w.c0, new: 'nothex' }));
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-request' });
  writeFileSync(w.req, '{"new":');
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-request' });
  expect(outboxFiles(w)).toEqual([]);
});

test('a signature write that fails leaves no refusal, and the retry writes the signed file', () => {
  const w = world();
  const c1 = good(w);
  w.ctx.hooks = {
    beforeSignWrite: () => {
      throw new Error('disk');
    },
  };
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ signedButUnwritten: true });
  expect(outboxFiles(w)).toEqual([]);
  expect(lines(w)).toHaveLength(2);
  w.ctx.hooks = undefined;
  const r = handleLanding(w.ctx, w.req, w.bundle);
  expect(r).toMatchObject({ signed: ['guard-signed', 'acme-shop', 1, w.c0, c1] });
  expect(outboxFiles(w)).toEqual([`signed-${c1}.json`]);
  expect(lines(w)).toHaveLength(2);
});

test('a retry after success returns the same seq and writes nothing to the ledger', () => {
  const w = world();
  const c1 = good(w);
  const first = handleLanding(w.ctx, w.req, w.bundle);
  rmSync(w.bundle);
  w.ctx.watch.inAlarm = true;
  const again = handleLanding(w.ctx, w.req, w.bundle);
  expect(again).toMatchObject({ signed: (first as { signed: unknown[] }).signed });
  expect(lines(w)).toHaveLength(2);
  const f = JSON.parse(readFileSync(join(w.outbox, `signed-${c1}.json`), 'utf8'));
  expect(verifyBytes(w.keys.publicKey, f.line, f.sig)).toBe(true);
});

test('an append that fails leaves the guard main at old and writes a refusal', () => {
  const w = world();
  const c1 = good(w);
  w.ctx.hooks = {
    beforeAppend: () => {
      throw new Error('disk');
    },
  };
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'io' });
  expectRefusal(w, c1, 'io', w.c0);
  expect(git(w.g, 'rev-parse', 'refs/heads/main')).toBe(w.c0);
  expect(lines(w)).toHaveLength(1);
});

/** Every file under the guard repository's objects folder, and count-objects. */
const objects = (w: World) => ({ files: readdirSync(join(w.g, 'objects'), { recursive: true }).map(String).sort(), count: git(w.g, 'count-objects', '-v') });

test('a refused bundle leaves no object in the guard repository', () => {
  const w = world();
  const c1 = good(w);
  const before = objects(w);
  const b = readFileSync(w.bundle);
  const intact = Buffer.from(b);
  b.fill(0x41, b.length - 30);
  writeFileSync(w.bundle, b);
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-bundle' });
  expect(objects(w)).toEqual(before);
  // the bundle holds c1; the request asks for a commit it does not have
  writeFileSync(w.bundle, intact);
  const c2 = commit(w.s, 'c.txt', 'two');
  request(w, w.c0, c2);
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-bundle' });
  expect(objects(w)).toEqual(before);
  expect(c1).not.toBe(c2);
});

test('a refused non-descendant bundle leaves no object and no throwaway repository', () => {
  const w = world();
  const c1 = commit(w.s, 'b.txt', 'one');
  git(w.g, 'fetch', '-q', w.s, 'main:refs/heads/main');
  appendLine(w.ledger, w.keys.privateKey, { seq: 1, prev: headOf(lines(w)), project: 'acme-shop', kind: 'landing', old: w.c0, new: c1, ids: [], time: 2000 });
  git(w.s, 'checkout', '-q', '-b', 'side', w.c0);
  const side = commit(w.s, 's.txt', 'side');
  git(w.s, 'bundle', 'create', w.bundle, 'side', `^${w.c0}`);
  writeFileSync(w.bundle, Buffer.from(readFileSync(w.bundle).toString('latin1').replace(`-${w.c0}`, `-${c1}`), 'latin1'));
  request(w, c1, side);
  const before = objects(w);
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'not-descendant' });
  expect(objects(w)).toEqual(before);
  expect(readdirSync(w.ctx.work).filter((n) => n !== 'git-home')).toEqual([]);
});

test('a bundle carrying a tree with a .git entry is refused, and leaves no object', () => {
  const w = world();
  const emptyTree = Buffer.from('4b825dc642cb6eb9a060e54bf8d69288fbee4904', 'hex');
  const raw = join(w.dir, 'tree.bin');
  writeFileSync(raw, Buffer.concat([Buffer.from('40000 .git\0'), emptyTree]));
  const tree = git(w.s, 'hash-object', '--literally', '-t', 'tree', '-w', raw);
  const evil = git(w.s, 'commit-tree', tree, '-p', w.c0, '-m', 'evil');
  git(w.s, 'update-ref', 'refs/heads/main', evil);
  git(w.s, 'bundle', 'create', w.bundle, 'main', `^${w.c0}`);
  request(w, w.c0, evil);
  const before = objects(w);
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'bad-bundle' });
  expectRefusal(w, evil, 'bad-bundle', w.c0);
  expect(objects(w)).toEqual(before);
});

test('a clock earlier than the last line is refused as clock', () => {
  const w = world();
  const c1 = good(w);
  w.clock.t = 500;
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'clock' });
  expectRefusal(w, c1, 'clock', w.c0);
  expect(lines(w)).toHaveLength(1);
});

test('a refusal creates the outbox, and a later signature removes the stale refusal', () => {
  const w = world();
  const c1 = good(w);
  rmSync(w.outbox, { recursive: true });
  w.ctx.watch.inAlarm = true;
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'alarm' });
  expectRefusal(w, c1, 'alarm', w.c0);
  w.ctx.watch.inAlarm = false;
  expect(handleLanding(w.ctx, w.req, w.bundle)).toMatchObject({ signed: expect.anything() });
  expect(outboxFiles(w)).toEqual([`signed-${c1}.json`]);
});

test('a relative request or bundle path is a programming error', () => {
  const w = world();
  expect(() => handleLanding(w.ctx, 'req.json', w.bundle)).toThrow(/absolute/);
  expect(() => handleLanding(w.ctx, w.req, 'x.bundle')).toThrow(/absolute/);
});

test('landing twice in a row: the second, on the new head, signs seq 2', () => {
  const w = world();
  const c1 = good(w);
  handleLanding(w.ctx, w.req, w.bundle);
  const c2 = commit(w.s, 'c.txt', 'two');
  git(w.s, 'bundle', 'create', w.bundle, 'main', `^${c1}`);
  request(w, c1, c2);
  w.clock.t = 6000;
  expect(handleLanding(w.ctx, w.req, w.bundle)).toMatchObject({ signed: ['guard-signed', 'acme-shop', 2, c1, c2] });
  expect(lines(w).map((l) => l.time)).toEqual([1000, 5000, 6000]);
  expect(refs(w)).toBe('refs/heads/main');
});

test('a ledger that cannot be verified refuses with io', () => {
  const w = world();
  const c1 = good(w);
  writeFileSync(w.ledger, 'garbage\n');
  expect(handleLanding(w.ctx, w.req, w.bundle)).toEqual({ refused: 'io' });
  expectRefusal(w, c1, 'io', w.c0);
});

describe('parseRequest', () => {
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const ok = { kind: 'landing', old: A, new: B };
  const p = (v: unknown) => parseRequest(JSON.stringify(v));

  test('the exact shape is accepted', () => {
    expect(p(ok)).toEqual({ old: A, new: B });
    expect(parseRequest(Buffer.from(JSON.stringify(ok)))).toEqual({ old: A, new: B });
    expect(p({ new: B, old: A, kind: 'landing' })).toEqual({ old: A, new: B });
  });

  test.each([
    ['an extra key', { ...ok, message: 'x' }],
    ['a missing key', { kind: 'landing', old: A }],
    ['another kind', { ...ok, kind: 'returned' }],
    ['upper-case hex', { ...ok, old: 'A'.repeat(40) }],
    ['short hex', { ...ok, new: 'b'.repeat(39) }],
    ['long hex', { ...ok, new: 'b'.repeat(41) }],
    ['a number', { ...ok, old: 5 }],
    ['an array', [ok]],
    ['null', null],
    ['a string', 'landing'],
  ])('%s is refused', (_n, v) => {
    expect(p(v)).toBeNull();
  });

  test('text that is not JSON is refused', () => {
    expect(parseRequest('')).toBeNull();
    expect(parseRequest('{"kind":')).toBeNull();
    expect(parseRequest(Buffer.from([0xff, 0xfe]))).toBeNull();
  });
});
