import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, linkSync, lstatSync, lutimesSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, test } from 'vitest';
import { appendLine, GENESIS_PREV, headOf, readChain, type LedgerLine } from './ledger.ts';
import type { Pins } from './pins.ts';
import { restore } from './restore.ts';
import { moveSecondNames } from './second-main.ts';
import { fingerprint, testKeyPair } from './sign.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';
import { DEV_TOOLS } from '../core/scripts/test/dev-tools.mjs';

afterEach(cleanTmp);

const IDENT = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.test' };
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('/usr/bin/git', args, {
    cwd,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: cwd, ...DEV_TOOLS, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...IDENT },
  }).trim();

function commit(repo: string, file: string, text: string): string {
  writeFileSync(join(repo, file), text);
  git(repo, 'add', file);
  git(repo, 'commit', '-q', '-m', text);
  return git(repo, 'rev-parse', 'HEAD');
}

const BASELINE = ['core\trepositoryformatversion = 0', 'core\tbare = false'];

// git's own upkeep is off only where asked: one row holds .git/config to the pinned one, line by line.
function world(quiet = false) {
  const dir = realpathSync(makeTmp('restore'));
  const repo = join(dir, 'repo');
  const outbox = join(dir, 'outbox');
  const inbox = join(dir, 'inbox');
  for (const d of [repo, outbox, inbox]) mkdirSync(d);
  git(repo, 'init', '-q', '-b', 'main');
  if (quiet) {
    git(repo, 'config', 'gc.auto', '0');
    git(repo, 'config', 'maintenance.auto', 'false');
  }
  const c0 = commit(repo, 'a.txt', 'zero');
  const c1 = commit(repo, 'b.txt', 'one');
  const keys = testKeyPair();
  const ledger = join(outbox, 'ledger.jsonl');
  const l0: LedgerLine = { seq: 0, prev: GENESIS_PREV, project: 'acme-shop', kind: 'install', old: '', new: c0, ids: [], time: 1000 };
  appendLine(ledger, keys.privateKey, l0);
  const chain = readChain(ledger, [keys.publicKey]);
  if (!chain.ok) throw new Error('setup');
  appendLine(ledger, keys.privateKey, { seq: 1, prev: headOf(chain.lines), project: 'acme-shop', kind: 'landing', old: c0, new: c1, ids: [], time: 2000 });
  const rs = statSync(repo);
  const gs = statSync(join(repo, '.git'));
  const p = { project: 'acme-shop', repo, repoDev: rs.dev, repoIno: rs.ino, gitDev: gs.dev, gitIno: gs.ino, outbox, inbox, guardPub: keys.publicKey, guardPubs: [keys.publicKey], configBaseline: BASELINE } as Pins;
  return { dir, repo, outbox, inbox, keys, ledger, c0, c1, p };
}

/** The commit of the branch written exactly `main`, from its own file or else its packed line; no git is asked. */
function mainText(repo: string): string | undefined {
  const git = join(repo, '.git');
  if (readdirSync(join(git, 'refs', 'heads')).includes('main')) return readFileSync(join(git, 'refs', 'heads', 'main'), 'utf8').trim();
  return readFileSync(join(git, 'packed-refs'), 'utf8')
    .split('\n')
    .find((l) => l.endsWith(' refs/heads/main'))
    ?.slice(0, 40);
}

/** Every branch git lists that is main in other letters. */
const otherSpellings = (repo: string): string[] =>
  git(repo, 'for-each-ref', '--format=%(refname)')
    .split('\n')
    .filter((n) => n !== 'refs/heads/main' && n.toLowerCase() === 'refs/heads/main');

describe('restore', () => {
  test('on a hand commit: makes the stray branch, puts main back at the head, the checkout matches, a notice is left', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    const r = restore(w.p);
    expect(r.ok).toBe(true);
    const stray = (r as { stray?: string }).stray!;
    expect(stray).toMatch(/^stray\/\d{8}-[0-9a-f]{7}$/);
    expect(stray.endsWith(hand.slice(0, 7))).toBe(true);
    expect(git(w.repo, 'rev-parse', `refs/heads/${stray}`)).toBe(hand);
    expect(git(w.repo, 'rev-parse', 'refs/heads/main')).toBe(w.c1);
    expect(existsSync(join(w.repo, 'hand.txt'))).toBe(false);
    expect(readFileSync(join(w.repo, 'b.txt'), 'utf8')).toBe('one');
    expect(git(w.repo, 'status', '--porcelain')).toBe('');
    const notices = readdirSync(w.inbox);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/^restore-\d+\.notice$/);
  });

  test('stray date is UTC yyyymmdd', () => {
    const w = world();
    commit(w.repo, 'hand.txt', 'hand');
    const r = restore(w.p, { now: () => Date.UTC(2026, 11, 9, 23, 59, 0) });
    expect((r as { stray: string }).stray).toMatch(/^stray\/20261209-/);
  });

  test('main already at the head: no stray, still ok', () => {
    const w = world();
    expect(restore(w.p)).toEqual({ ok: true });
    expect(git(w.repo, 'branch', '--list', 'stray/*')).toBe('');
  });

  test('main at an older ledger line: moved forward without a stray', () => {
    const w = world();
    git(w.repo, 'reset', '-q', '--hard', w.c0);
    expect(restore(w.p)).toEqual({ ok: true });
    expect(git(w.repo, 'rev-parse', 'refs/heads/main')).toBe(w.c1);
    expect(existsSync(join(w.repo, 'b.txt'))).toBe(true);
  });

  test('a dirty checkout is refused and main is unchanged', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    writeFileSync(join(w.repo, 'a.txt'), 'edited');
    const r = restore(w.p);
    expect(r.ok).toBe(false);
    expect(git(w.repo, 'rev-parse', 'refs/heads/main')).toBe(hand);
    expect(git(w.repo, 'branch', '--list', 'stray/*')).toBe('');
    expect(readdirSync(w.inbox)).toEqual([]);
  });

  test('an existing stray name is refused', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    const now = () => Date.UTC(2026, 11, 9, 12, 0, 0);
    git(w.repo, 'branch', `stray/20261209-${hand.slice(0, 7)}`, w.c0);
    const r = restore(w.p, { now });
    expect(r.ok).toBe(false);
    expect(git(w.repo, 'rev-parse', 'refs/heads/main')).toBe(hand);
  });

  test('a replace ref is moved aside', () => {
    const w = world();
    git(w.repo, 'replace', w.c0, w.c1);
    expect(existsSync(join(w.repo, '.git', 'refs', 'replace'))).toBe(true);
    const r = restore(w.p, { now: () => 1234 });
    expect(r.ok).toBe(true);
    expect(existsSync(join(w.repo, '.git', 'refs', 'replace'))).toBe(false);
    expect(readdirSync(join(w.repo, '.git', 'guard-restored-1234', 'replace'))).toEqual([w.c0]);
  });

  test('grafts and alternates are moved aside', () => {
    const w = world();
    mkdirSync(join(w.repo, '.git', 'info'), { recursive: true });
    writeFileSync(join(w.repo, '.git', 'info', 'grafts'), `${w.c1}\n`);
    writeFileSync(join(w.repo, '.git', 'objects', 'info', 'alternates'), '/nonexistent/objects\n');
    const r = restore(w.p, { now: () => 55 });
    expect(r.ok).toBe(true);
    expect(existsSync(join(w.repo, '.git', 'info', 'grafts'))).toBe(false);
    expect(existsSync(join(w.repo, '.git', 'objects', 'info', 'alternates'))).toBe(false);
    expect(readdirSync(join(w.repo, '.git', 'guard-restored-55')).sort()).toEqual(['alternates', 'config', 'grafts']);
  });

  test('a link where the folder for what is moved is to be: refused before anything changes, and nothing is written behind it', () => {
    const w = world();
    git(w.repo, 'config', 'alias.x', 'status');
    writeFileSync(join(w.repo, '.git', 'info', 'grafts'), `${w.c1}\n`);
    const config = readFileSync(join(w.repo, '.git', 'config'), 'utf8');
    mkdirSync(join(w.dir, 'elsewhere'));
    symlinkSync(join(w.dir, 'elsewhere'), join(w.repo, '.git', 'guard-restored-56'));
    expect(restore(w.p, { now: () => 56 })).toEqual({ ok: false, why: '.git/guard-restored-56 is not a folder of its own' });
    expect(readdirSync(join(w.dir, 'elsewhere'))).toEqual([]);
    expect(readFileSync(join(w.repo, '.git', 'config'), 'utf8')).toBe(config);
    expect(existsSync(join(w.repo, '.git', 'info', 'grafts'))).toBe(true);
  });

  test('a real folder of that name that is there already is used, and what is in it stays', () => {
    const w = world();
    git(w.repo, 'config', 'alias.x', 'status');
    mkdirSync(join(w.repo, '.git', 'guard-restored-57'));
    writeFileSync(join(w.repo, '.git', 'guard-restored-57', 'mine'), 'mine');
    expect(restore(w.p, { now: () => 57 })).toEqual({ ok: true });
    expect(readdirSync(join(w.repo, '.git', 'guard-restored-57')).sort()).toEqual(['config', 'mine']);
    expect(readFileSync(join(w.repo, '.git', 'guard-restored-57', 'config'), 'utf8')).toContain('alias');
  });

  test('the core and extensions lines are put back from the pins; only user name and email stay', () => {
    const w = world();
    const cfg = join(w.repo, '.git', 'config');
    writeFileSync(cfg, '[core]\n\trepositoryformatversion = 0\n\tfsmonitor = evil\n[extensions]\n\tworktreeConfig = true\n[user]\n\tname = a\n\tsshCommand = evil\n[remote "origin"]\n\turl = file:///nowhere\n[filter "x"]\n\tclean = evil\n');
    const r = restore(w.p);
    expect(r.ok).toBe(true);
    // Chosen: only user name and email survive besides the pins' lines; remotes and every other section are dropped.
    expect(readFileSync(cfg, 'utf8')).toBe('[user]\n\tname = a\n[core]\n\trepositoryformatversion = 0\n\tbare = false\n');
    expect(git(w.repo, 'status', '--porcelain')).toBe('');
  });

  test('an unverifiable ledger line is refused', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    const other = testKeyPair().publicKey;
    const wrong = { ...w.p, guardPub: other, guardPubs: [other] } as Pins;
    const r = restore(wrong);
    expect(r.ok).toBe(false);
    expect(git(w.repo, 'rev-parse', 'refs/heads/main')).toBe(hand);
  });

  test('a torn or missing ledger copy is refused', () => {
    const w = world();
    writeFileSync(w.ledger, readFileSync(w.ledger, 'utf8').slice(0, -5));
    expect(restore(w.p).ok).toBe(false);
    const v = world();
    writeFileSync(v.ledger, '');
    expect(restore(v.p).ok).toBe(false);
  });

  test('a head commit the repository does not hold is refused', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    const keys = w.keys;
    const chain = readChain(w.ledger, [keys.publicKey]);
    if (!chain.ok) throw new Error('setup');
    appendLine(w.ledger, keys.privateKey, { seq: 2, prev: headOf(chain.lines), project: 'acme-shop', kind: 'landing', old: w.c1, new: 'd'.repeat(40), ids: [], time: 3000 });
    expect(restore(w.p).ok).toBe(false);
    expect(git(w.repo, 'rev-parse', 'refs/heads/main')).toBe(hand);
  });

  test('a checkout not on main is refused', () => {
    const w = world();
    git(w.repo, 'checkout', '-q', '-b', 'side');
    expect(restore(w.p).ok).toBe(false);
  });

  // ---- a hostile .git is cleaned with no git process, and the result is confirmed ----

  test('finding 1: a planted filter driver never runs', () => {
    const w = world();
    commit(w.repo, 'hand.txt', 'hand');
    const marker = join(w.dir, 'marker');
    writeFileSync(join(w.repo, '.git', 'info', 'attributes'), '* filter=x\n');
    writeFileSync(join(w.repo, '.git', 'config'), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n[filter "x"]\n\tclean = touch ${marker}; cat\n\tsmudge = touch ${marker}; cat\n`);
    const r = restore(w.p);
    expect(existsSync(marker)).toBe(false);
    expect(r.ok).toBe(true);
    expect(existsSync(join(w.repo, '.git', 'info', 'attributes'))).toBe(false);
  });

  test('finding 1: a driver named by core.attributesFile or an include never runs', () => {
    const w = world();
    commit(w.repo, 'hand.txt', 'hand');
    const marker = join(w.dir, 'marker2');
    writeFileSync(join(w.dir, 'attrs'), '* filter=y\n');
    writeFileSync(join(w.dir, 'extra'), `[filter "y"]\n\tclean = touch ${marker}; cat\n`);
    writeFileSync(join(w.repo, '.git', 'config'), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tattributesFile = ${join(w.dir, 'attrs')}\n[include]\n\tpath = ${join(w.dir, 'extra')}\n`);
    const r = restore(w.p);
    expect(existsSync(marker)).toBe(false);
    expect(r.ok).toBe(true);
  });

  test('finding 2: a planted reftable cannot leave main on the hand commit', () => {
    const w = world();
    // A real reftable that holds main at the head, copied from a clone made before the hand commit; the loose main is the hand commit.
    const clone = join(w.dir, 'clone');
    git(w.dir, 'clone', '-q', '--ref-format=reftable', w.repo, clone);
    commit(w.repo, 'hand.txt', 'hand');
    cpSync(join(clone, '.git', 'reftable'), join(w.repo, '.git', 'reftable'), { recursive: true });
    writeFileSync(join(w.repo, '.git', 'config'), '[core]\n\trepositoryformatversion = 1\n[extensions]\n\trefStorage = reftable\n');
    const r = restore(w.p);
    expect(r.ok).toBe(true);
    expect(git(w.repo, 'rev-parse', 'refs/heads/main')).toBe(w.c1);
    expect(existsSync(join(w.repo, '.git', 'reftable'))).toBe(false);
  });

  test('finding 3: an unknown extension does not stop restore', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    writeFileSync(join(w.repo, '.git', 'config'), '[core]\n\trepositoryformatversion = 1\n[extensions]\n\tfrobnicate = true\n');
    const r = restore(w.p);
    expect(r.ok).toBe(true);
    expect(git(w.repo, 'rev-parse', 'refs/heads/main')).toBe(w.c1);
    expect(git(w.repo, 'rev-parse', `refs/heads/${(r as { stray: string }).stray}`)).toBe(hand);
  });

  test('finding 4: a header with text after its bracket does not smuggle a core line', () => {
    const w = world();
    writeFileSync(join(w.repo, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n\tbare = false\n[user][core]\n\thooksPath = /nowhere/evil\n[user] hooksPath = /nowhere/evil2\n');
    const r = restore(w.p);
    expect(r.ok).toBe(true);
    const text = readFileSync(join(w.repo, '.git', 'config'), 'utf8');
    expect(text).not.toContain('hooksPath');
    expect(text).toBe('[core]\n\trepositoryformatversion = 0\n\tbare = false\n');
  });

  test('finding 5: refs/replace entries that were packed are removed and kept aside', () => {
    const w = world();
    git(w.repo, 'replace', w.c0, w.c1);
    git(w.repo, 'pack-refs', '--all');
    expect(git(w.repo, 'for-each-ref', 'refs/replace/')).toContain(w.c0);
    const r = restore(w.p, { now: () => 77 });
    expect(r.ok).toBe(true);
    expect(git(w.repo, 'for-each-ref', 'refs/replace/')).toBe('');
    expect(readFileSync(join(w.repo, '.git', 'guard-restored-77', 'packed-refs-replace'), 'utf8')).toContain(`refs/replace/${w.c0}`);
    expect(readFileSync(join(w.repo, '.git', 'packed-refs'), 'utf8')).toContain('refs/heads/main');
  });

  test('finding 6: commondir and shallow are moved aside', () => {
    const w = world();
    writeFileSync(join(w.repo, '.git', 'commondir'), '.\n');
    writeFileSync(join(w.repo, '.git', 'shallow'), `${w.c0}\n`);
    const r = restore(w.p, { now: () => 88 });
    expect(r.ok).toBe(true);
    expect(readdirSync(join(w.repo, '.git', 'guard-restored-88')).sort()).toEqual(['commondir', 'config', 'shallow']);
  });

  test('finding 6: a sign that is still there is named and the answer is not ok', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    git(w.repo, 'pack-refs', '--all');
    const packed = join(w.repo, '.git', 'packed-refs');
    const mainLine = readFileSync(packed, 'utf8')
      .split('\n')
      .find((l) => l.endsWith(' refs/heads/main'))!;
    writeFileSync(packed, readFileSync(packed, 'utf8').replace(`${mainLine}\n`, `${mainLine}\n${mainLine}\n`));
    const r = restore(w.p);
    expect(r.ok).toBe(false);
    expect((r as { why: string }).why).toContain('packed-duplicate');
    expect(hand).toHaveLength(40);
  });

  test('finding 7: a key line at the tail does not become the head, and the rotated key verifies', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    const next = testKeyPair();
    const chain = readChain(w.ledger, [w.keys.publicKey]);
    if (!chain.ok) throw new Error('setup');
    appendLine(w.ledger, w.keys.privateKey, { seq: 2, prev: headOf(chain.lines), project: 'acme-shop', kind: 'key', old: fingerprint(w.keys.publicKey), new: fingerprint(next.publicKey), ids: [], time: 3000 });
    expect(restore(w.p).ok).toBe(false);
    expect(git(w.repo, 'rev-parse', 'refs/heads/main')).toBe(hand);
    const r = restore({ ...w.p, guardPubs: [w.keys.publicKey, next.publicKey] } as Pins);
    expect(r.ok).toBe(true);
    expect(git(w.repo, 'rev-parse', 'refs/heads/main')).toBe(w.c1);
  });

  test('a refusal after the clean says that .git was cleaned and main was not changed', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    writeFileSync(join(w.repo, 'a.txt'), 'edited');
    const r = restore(w.p);
    expect(r.ok).toBe(false);
    expect((r as { why: string }).why).toMatch(/cleaned.*main is unchanged/);
    expect(git(w.repo, 'rev-parse', 'refs/heads/main')).toBe(hand);
  });

  // ---- later cases 2 ----

  test('round 2, important: a driver in config.worktree never runs when worktreeConfig is pinned', () => {
    const w = world();
    commit(w.repo, '.gitattributes', '* filter=x\n');
    const marker = join(w.dir, 'marker3');
    const p = { ...w.p, configBaseline: ['core\trepositoryformatversion = 1', 'core\tbare = false', 'extensions\tworktreeConfig = true'] } as Pins;
    writeFileSync(join(w.repo, '.git', 'config'), '[core]\n\trepositoryformatversion = 1\n\tbare = false\n[extensions]\n\tworktreeConfig = true\n');
    writeFileSync(join(w.repo, '.git', 'config.worktree'), `[filter "x"]\n\tclean = touch ${marker}; cat\n\tsmudge = touch ${marker}; cat\n`);
    writeFileSync(join(w.repo, 'b.txt'), 'edited');
    const r = restore(p);
    expect(existsSync(marker)).toBe(false);
    expect(r.ok).toBe(false);
    expect(existsSync(join(w.repo, '.git', 'config.worktree'))).toBe(false);
  });

  test('round 2, minor 2: a .git that is a link to another repository is refused and neither repository is touched', () => {
    const w = world();
    const other = world();
    const before = { main: git(other.repo, 'rev-parse', 'refs/heads/main'), cfg: readFileSync(join(other.repo, '.git', 'config'), 'utf8'), names: readdirSync(join(other.repo, '.git')).sort() };
    renameSync(join(w.repo, '.git'), join(w.dir, 'dotgit-real'));
    symlinkSync(join(other.repo, '.git'), join(w.repo, '.git'));
    const r = restore(w.p);
    expect(r.ok).toBe(false);
    expect(git(other.repo, 'rev-parse', 'refs/heads/main')).toBe(before.main);
    expect(readFileSync(join(other.repo, '.git', 'config'), 'utf8')).toBe(before.cfg);
    expect(readdirSync(join(other.repo, '.git')).sort()).toEqual(before.names);
    expect(readdirSync(join(w.dir, 'dotgit-real'))).not.toContain('guard-restored-1');
  });

  // restore takes no path of its own any more: it acts on p.repo, and only if its dev and ino are the pinned ones.
  test('round 2, minor 2: a repository path whose folder is not the pinned one is refused', () => {
    const w = world();
    const other = world();
    const before = readFileSync(join(other.repo, '.git', 'config'), 'utf8');
    commit(other.repo, 'hand.txt', 'hand');
    expect(restore({ ...w.p, repo: other.repo } as Pins).ok).toBe(false);
    expect(readFileSync(join(other.repo, '.git', 'config'), 'utf8')).toBe(before);
  });

  test('round 2, minor 3: a symlinked .git/info is moved as a link and its target is left alone', () => {
    const w = world();
    const outside = join(w.dir, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'attributes'), '* filter=x\n');
    writeFileSync(join(outside, 'grafts'), `${w.c1}\n`);
    renameSync(join(w.repo, '.git', 'info'), join(w.dir, 'info-real'));
    symlinkSync(outside, join(w.repo, '.git', 'info'));
    const r = restore(w.p, { now: () => 99 });
    expect(r.ok).toBe(true);
    expect(readFileSync(join(outside, 'attributes'), 'utf8')).toBe('* filter=x\n');
    expect(readFileSync(join(outside, 'grafts'), 'utf8')).toBe(`${w.c1}\n`);
    expect(existsSync(join(w.repo, '.git', 'info'))).toBe(false);
    expect(lstatSync(join(w.repo, '.git', 'guard-restored-99', 'info')).isSymbolicLink()).toBe(true);
  });

  test('round 2, minor 3: a symlinked refs or objects folder is refused before anything changes', () => {
    const w = world();
    renameSync(join(w.repo, '.git', 'objects'), join(w.dir, 'objects-real'));
    symlinkSync(join(w.dir, 'objects-real'), join(w.repo, '.git', 'objects'));
    const cfg = readFileSync(join(w.repo, '.git', 'config'), 'utf8');
    const r = restore(w.p);
    expect(r.ok).toBe(false);
    expect(readFileSync(join(w.repo, '.git', 'config'), 'utf8')).toBe(cfg);
  });

  test('round 2, minor 4: program, path and hook keys in the pinned core lines are dropped too', () => {
    const w = world();
    const p = { ...w.p, configBaseline: [...BASELINE, 'core\thooksPath = /nowhere', 'core\tsshCommand = evil', 'core\tEditor = evil', 'core\tworktree = /x'] } as Pins;
    expect(restore(p).ok).toBe(true);
    expect(readFileSync(join(w.repo, '.git', 'config'), 'utf8')).toBe('[core]\n\trepositoryformatversion = 0\n\tbare = false\n');
  });

  test('round 2, minor 5: the commit-graph is moved aside', () => {
    const w = world();
    git(w.repo, 'commit-graph', 'write', '--reachable');
    mkdirSync(join(w.repo, '.git', 'objects', 'info', 'commit-graphs'));
    writeFileSync(join(w.repo, '.git', 'objects', 'info', 'commit-graphs', 'commit-graph-chain'), '');
    expect(existsSync(join(w.repo, '.git', 'objects', 'info', 'commit-graph'))).toBe(true);
    const r = restore(w.p, { now: () => 66 });
    expect(r.ok).toBe(true);
    expect(existsSync(join(w.repo, '.git', 'objects', 'info', 'commit-graph'))).toBe(false);
    expect(existsSync(join(w.repo, '.git', 'objects', 'info', 'commit-graphs'))).toBe(false);
    expect(readdirSync(join(w.repo, '.git', 'guard-restored-66'))).toEqual(expect.arrayContaining(['commit-graph', 'commit-graphs']));
  });

  test('round 2, minor 6: assume-unchanged and skip-worktree bits do not hide a changed file', () => {
    const w = world();
    git(w.repo, 'update-index', '--assume-unchanged', 'a.txt');
    git(w.repo, 'update-index', '--skip-worktree', 'b.txt');
    writeFileSync(join(w.repo, 'a.txt'), 'hidden one');
    writeFileSync(join(w.repo, 'b.txt'), 'hidden two');
    expect(git(w.repo, 'status', '--porcelain')).toBe('');
    const r = restore(w.p);
    expect(r.ok).toBe(false);
    expect((r as { why: string }).why).toContain('dirty');
  });

  test('round 2, minor 6: the bits are cleared on a clean file and restore goes on', () => {
    const w = world();
    git(w.repo, 'update-index', '--assume-unchanged', 'a.txt');
    commit(w.repo, 'hand.txt', 'hand');
    expect(restore(w.p).ok).toBe(true);
    expect(git(w.repo, 'ls-files', '-v')).not.toMatch(/^[a-zS]/m);
  });

  test('round 2, minor 7: a symbolic main is named as the reason', () => {
    const w = world();
    git(w.repo, 'branch', 'evil');
    writeFileSync(join(w.repo, '.git', 'refs', 'heads', 'main'), 'ref: refs/heads/evil\n');
    const r = restore(w.p);
    expect(r.ok).toBe(false);
    expect((r as { why: string }).why).toContain('symbolic ref');
  });

  // ---- main taken by its exact name ----

  test('main gone and a tag named refs/heads/main: refused with the reason, and nothing is made or moved', () => {
    const w = world();
    git(w.repo, 'update-ref', 'refs/tags/refs/heads/main', w.c0);
    git(w.repo, 'update-ref', '-d', 'refs/heads/main');
    const r = restore(w.p);
    expect(r).toEqual({ ok: false, why: 'refs/heads/main is not a commit; the .git folder was cleaned and main is unchanged' });
    expect(git(w.repo, 'for-each-ref', '--format=%(refname)')).toBe('refs/tags/refs/heads/main');
  });

  test('a branch Main beside a packed main: restored, with the hand commit on a stray branch', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    git(w.repo, 'pack-refs', '--all');
    git(w.repo, 'update-ref', 'refs/heads/Main', w.c1);
    // On a disk that ignores case, git now looks main up as Main: the checkout at that commit is clean.
    git(w.repo, 'reset', '-q', '--hard', w.c1);
    const r = restore(w.p);
    expect(r).toEqual({ ok: true, stray: expect.stringMatching(/^stray\/\d{8}-[0-9a-f]{7}$/), told: ['the branch Main was moved aside'] });
    expect(mainText(w.repo)).toBe(w.c1);
    expect(otherSpellings(w.repo)).toEqual([]);
    expect(git(w.repo, 'rev-parse', `refs/heads/${(r as { stray: string }).stray}`)).toBe(hand);
    expect(git(w.repo, 'rev-parse', 'HEAD')).toBe(w.c1);
    expect(git(w.repo, 'status', '--porcelain')).toBe('');
  });

  test('only a branch Main, which a disk that ignores case also finds as main: restored as main, with no stray', () => {
    const w = world();
    renameSync(join(w.repo, '.git', 'refs', 'heads', 'main'), join(w.repo, '.git', 'refs', 'heads', 'aside'));
    renameSync(join(w.repo, '.git', 'refs', 'heads', 'aside'), join(w.repo, '.git', 'refs', 'heads', 'Main'));
    const r = restore(w.p);
    expect(r).toEqual({ ok: true, told: ['the branch Main was renamed to main'] });
    expect(git(w.repo, 'for-each-ref', '--format=%(objectname) %(refname)')).toBe(`${w.c1} refs/heads/main`);
  });

  test.each([
    ['the same commit: main moves, the commit is kept, and the duplicate is named', false],
    ['two commits: refused, and nothing is moved', true],
  ])('main packed twice, %s', (_name, differ) => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    git(w.repo, 'pack-refs', '--all');
    const packed = join(w.repo, '.git', 'packed-refs');
    const line = `${hand} refs/heads/main\n`;
    const second = differ ? `${w.c0} refs/heads/main\n` : line;
    // The hand commit is the one git looks up in both cases, so the checkout is clean.
    writeFileSync(packed, readFileSync(packed, 'utf8').replace(line, second + line));
    if (git(w.repo, 'rev-parse', 'refs/heads/main') !== hand) writeFileSync(packed, readFileSync(packed, 'utf8').replace(second + line, line + second));
    expect(git(w.repo, 'rev-parse', 'refs/heads/main')).toBe(hand);
    const r = restore(w.p);
    expect(r.ok).toBe(false);
    if (differ) {
      expect((r as { why: string }).why).toMatch(/^refs\/heads\/main is not a commit; .*main is unchanged$/);
      expect(git(w.repo, 'branch', '--list', 'stray/*')).toBe('');
    } else {
      expect((r as { why: string }).why).toMatch(/^signs left: packed-duplicate; .*main was moved to the head$/);
      expect(readFileSync(join(w.repo, '.git', 'refs', 'heads', 'main'), 'utf8')).toBe(`${w.c1}\n`);
      expect(git(w.repo, 'for-each-ref', '--format=%(objectname)', 'refs/heads/stray/')).toBe(hand);
    }
  });
});

// ---- the head held against its hashes before anything moves ----

type World = ReturnType<typeof world>;

const gitIn = (cwd: string, input: Buffer, ...args: string[]): string =>
  execFileSync('/usr/bin/git', args, {
    cwd,
    input,
    env: { PATH: '/usr/bin:/bin', HOME: cwd, DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...IDENT },
  })
    .toString()
    .trim();

/** The ledger's next landing, at `head`. */
function land(w: World, head: string): void {
  const chain = readChain(w.ledger, [w.keys.publicKey]);
  if (!chain.ok) throw new Error('setup');
  appendLine(w.ledger, w.keys.privateKey, { seq: chain.lines.length, prev: headOf(chain.lines), project: 'acme-shop', kind: 'landing', old: w.c1, new: head, ids: [], time: 3000 });
}

function commitAll(repo: string, message: string): string {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

const loose = (repo: string, id: string): string => join(repo, '.git', 'objects', id.slice(0, 2), id.slice(2));

/** Puts `bytes` where the object `id` lies. git makes its objects read-only, so the file is made anew. */
function forge(repo: string, id: string, bytes: Buffer): void {
  unlinkSync(loose(repo, id));
  writeFileSync(loose(repo, id), bytes);
}

const zobject = (type: string, text: string): Buffer => deflateSync(Buffer.from(`${type} ${Buffer.byteLength(text)}\0${text}`));

/** Every file of the checkout with what it holds, `.git` left out. */
function filesOf(dir: string, under = ''): string[] {
  return readdirSync(join(dir, under))
    .filter((n) => under !== '' || n !== '.git')
    .sort()
    .flatMap((n) => {
      const rel = join(under, n);
      const s = lstatSync(join(dir, rel));
      if (s.isDirectory()) return [`${rel}/`, ...filesOf(dir, rel)];
      return [`${rel}: ${s.isSymbolicLink() ? readlinkSync(join(dir, rel)) : readFileSync(join(dir, rel), 'utf8')}`];
    });
}

const stateOf = (repo: string) => ({
  main: readFileSync(join(repo, '.git', 'refs', 'heads', 'main'), 'utf8'),
  HEAD: readFileSync(join(repo, '.git', 'HEAD'), 'utf8'),
  index: readFileSync(join(repo, '.git', 'index')).toString('base64'),
  files: filesOf(repo),
  branches: git(repo, 'for-each-ref', '--format=%(objectname) %(refname)'),
});

/** main at a commit the ledger does not know, and a signed head that would change two of its files and keep one. */
function forgeWorld() {
  const w = world(true);
  mkdirSync(join(w.repo, 'deep', 'er'), { recursive: true });
  writeFileSync(join(w.repo, 'keep.txt'), 'same');
  writeFileSync(join(w.repo, 'write.txt'), 'old');
  writeFileSync(join(w.repo, 'deep', 'er', 'x.txt'), 'old deep');
  const before = commitAll(w.repo, 'before');
  writeFileSync(join(w.repo, 'write.txt'), 'new');
  writeFileSync(join(w.repo, 'deep', 'er', 'x.txt'), 'new deep');
  const head = commitAll(w.repo, 'head');
  land(w, head);
  git(w.repo, 'reset', '-q', '--hard', before);
  const id = (spec: string): string => git(w.repo, 'rev-parse', spec);
  /** The object at `spec` of the head, overwritten with the loose file of the object at `other`. */
  const swap = (spec: string, other: string): void => forge(w.repo, id(spec), readFileSync(loose(w.repo, id(other))));
  return { ...w, before, head, id, swap };
}

describe('restore holds the head against its hashes', () => {
  test.each<[string, string, (w: ReturnType<typeof forgeWorld>) => void]>([
    ['a forged commit', 'the commit', (w) => w.swap(w.head, w.before)],
    ['a forged top folder', 'the top folder', (w) => w.swap(`${w.head}^{tree}`, `${w.before}^{tree}`)],
    ['a forged folder two levels down', 'deep/er', (w) => w.swap(`${w.head}:deep/er`, `${w.before}:deep/er`)],
    ['a forged file that would be written', 'write.txt', (w) => forge(w.repo, w.id(`${w.head}:write.txt`), zobject('blob', 'bad'))],
    ['a forged file that is the same in both commits', 'keep.txt', (w) => forge(w.repo, w.id(`${w.head}:keep.txt`), zobject('blob', 'evil'))],
    ['a missing file object', 'write.txt', (w) => unlinkSync(loose(w.repo, w.id(`${w.head}:write.txt`)))],
    ['a folder where a file is listed', 'write.txt', (w) => w.swap(`${w.head}:write.txt`, `${w.before}^{tree}`)],
  ])('%s is refused with its path, and nothing moves', (_name, path, spoil) => {
    const w = forgeWorld();
    spoil(w);
    const was = stateOf(w.repo);
    const r = restore(w.p);
    expect(r).toEqual({ ok: false, why: `the head does not match its hash at ${path}; the .git folder was cleaned and main is unchanged` });
    expect(stateOf(w.repo)).toEqual(was);
    expect(readdirSync(w.inbox)).toEqual([]);
  });

  // The size in an object's own header is what the buffer for it is sized by.
  test('a file object that says it is far larger than it is: refused, and nothing moves', () => {
    const w = forgeWorld();
    forge(w.repo, w.id(`${w.head}:write.txt`), deflateSync(Buffer.from('blob 1000000000000\0new')));
    const was = stateOf(w.repo);
    const r = restore(w.p);
    expect(r.ok).toBe(false);
    expect((r as { why: string }).why).toMatch(/main is unchanged$/);
    expect(stateOf(w.repo)).toEqual(was);
    expect(readdirSync(w.inbox)).toEqual([]);
  });

  /** A head built by `build` on top of `c1`, signed, with main back at `c1`. */
  function headWith(build: (repo: string) => string) {
    const w = world(true);
    const head = build(w.repo);
    land(w, head);
    git(w.repo, 'reset', '-q', '--hard', w.c1);
    return { ...w, head };
  }

  /** A commit whose top folder is that of HEAD and one entry more, whatever git would write to disk for it. */
  function withEntry(repo: string, entry: Buffer): string {
    const listed = execFileSync('/usr/bin/git', ['ls-tree', '-z', 'HEAD'], { cwd: repo, env: { PATH: '/usr/bin:/bin', HOME: repo, DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer' } });
    const tree = gitIn(repo, Buffer.concat([listed, entry, Buffer.from([0])]), 'mktree', '-z', '--missing');
    return git(repo, 'commit-tree', tree, '-p', 'HEAD', '-m', 'entry');
  }

  const written = (files: Record<string, string | Buffer>) => (repo: string): string => {
    for (const [name, content] of Object.entries(files)) writeFileSync(join(repo, name), content);
    return commitAll(repo, 'head');
  };
  const MB = 1024 * 1024;

  test.each<[string, (repo: string) => string, (repo: string) => void]>([
    ['a submodule entry', (repo) => withEntry(repo, Buffer.from(`160000 commit ${'e'.repeat(40)}\tsub`)), (repo) => expect(statSync(join(repo, 'sub')).isDirectory()).toBe(true)],
    [
      'a link',
      (repo) => {
        symlinkSync('a.txt', join(repo, 'link'));
        return commitAll(repo, 'head');
      },
      (repo) => expect(readlinkSync(join(repo, 'link'))).toBe('a.txt'),
    ],
    ['an empty file', written({ 'empty.txt': '' }), (repo) => expect(statSync(join(repo, 'empty.txt')).size).toBe(0)],
    ['a file name with a newline', written({ 'two\nlines.txt': 'n' }), (repo) => expect(readFileSync(join(repo, 'two\nlines.txt'), 'utf8')).toBe('n')],
    ['a file over 8 MB', written({ 'big.bin': Buffer.alloc(17 * MB, 'b') }), (repo) => expect(statSync(join(repo, 'big.bin')).size).toBe(17 * MB)],
    [
      'more than 8 MB in many files',
      written(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`part${i}.bin`, Buffer.alloc(1.5 * MB, `${i} `)]))),
      (repo) => expect(statSync(join(repo, 'part11.bin')).size).toBe(1.5 * MB),
    ],
  ])('a head with %s is restored', (_name, build, there) => {
    const w = headWith(build);
    expect(restore(w.p)).toEqual({ ok: true });
    expect(git(w.repo, 'rev-parse', 'refs/heads/main')).toBe(w.head);
    there(w.repo);
  });

  // This disk takes no name that is not UTF-8, so git cannot write the file: what is held here is that the check of
  // the hashes is not what refuses.
  test('a head with a file name that is no UTF-8 passes the check, and git says what it cannot write', () => {
    const w = headWith((repo) => {
      const blob = gitIn(repo, Buffer.from('n'), 'hash-object', '-w', '--stdin');
      return withEntry(repo, Buffer.concat([Buffer.from(`100644 blob ${blob}\t`), Buffer.from([0x62, 0xff, 0x2e, 0x74, 0x78, 0x74])]));
    });
    const r = restore(w.p);
    expect((r as { why: string }).why).not.toContain('does not match its hash');
    expect((r as { why: string }).why).toMatch(/unable to create file .*Illegal byte sequence/);
  });
});

// ---- a second name of main moved aside ----

describe('restore moves a second name of main aside', () => {
  const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
  const run = (w: World) => restore(w.p, { now: () => NOW });
  const whyOf = (r: ReturnType<typeof restore>): string => (r.ok ? 'restored' : r.why);
  const strayOf = (id: string): string => `stray/20261223-${id.slice(0, 7)}`;
  const at = (w: World, ...parts: string[]): string => join(w.repo, '.git', ...parts);
  const headsDir = (w: World, ...parts: string[]): string => at(w, 'refs', 'heads', ...parts);
  const aside = (w: World, name: string): string => at(w, `guard-restored-${NOW}`, name);
  const packedText = (w: World): string => (existsSync(at(w, 'packed-refs')) ? readFileSync(at(w, 'packed-refs'), 'utf8') : '');
  const branchAt = (w: World, name: string): string => git(w.repo, 'rev-parse', `refs/heads/${name}`);
  const strays = (w: World): string[] =>
    git(w.repo, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads/stray/')
      .split('\n')
      .filter((l) => l !== '')
      .sort();
  const strayLines = (...ids: string[]): string[] => ids.map((id) => `${id} refs/heads/${strayOf(id)}`).sort();
  /** Every branch that holds the commit. */
  const holders = (w: World, id: string): string => git(w.repo, 'for-each-ref', '--contains', id, '--format=%(refname)', 'refs/heads/');
  /** Does what a refusal says is to be done: each step must stand in it word for word. */
  function follow(w: World, why: string, ...steps: string[]): void {
    for (const step of steps) {
      expect(why).toContain(step);
      const [program, ...args] = step.split(' ');
      if (program === 'git') git(w.repo, ...args);
      else execFileSync(`/bin/${program}`, args, { cwd: w.repo });
    }
  }
  const DIRTY = 'the checkout is dirty; put the changed files back, or commit them with git commit -a, and run restore again: that commit is then kept on a stray branch';

  /** What is told of a move, with the commit that was kept, if one was. */
  const BACK = 'HEAD was set back to main';
  const keptOn = (id?: string): string => (id === undefined ? '' : `, its commit is on ${strayOf(id)}`);
  const movedAside = (id?: string, name = 'Main'): string => `the branch ${name} was moved aside${keptOn(id)}`;
  const renamed = (id?: string): string => `the branch Main was renamed to main${keptOn(id)}`;
  const mainMade = (name: string): string => `main was made at the commit of the branch ${name}`;

  /** A commit on main that the ledger does not know, with main and the checkout put back at the head. */
  function sideCommit(w: World, file = 'hand.txt'): string {
    const id = commit(w.repo, file, file);
    git(w.repo, 'reset', '-q', '--hard', w.c1);
    return id;
  }

  /** As people get here: main packed, `checkout -b Main`, a commit. HEAD and the checkout stand at Main. */
  function handOnMain(w: World): string {
    git(w.repo, 'pack-refs', '--all');
    git(w.repo, 'checkout', '-q', '-b', 'Main');
    return commit(w.repo, 'hand.txt', 'hand');
  }

  /** packed-refs written by hand, one line for each branch named. */
  const writePacked = (w: World, ...refs: [string, string][]): void => writeFileSync(at(w, 'packed-refs'), refs.map(([id, ref]) => `${id} ${ref}\n`).join(''));

  /** Everything a refusal must leave as it was, read without git but for the list of branches. */
  const snapshot = (w: World) => ({
    heads: (readdirSync(headsDir(w), { recursive: true }) as string[]).sort().map((n) => {
      const s = lstatSync(headsDir(w, n));
      if (s.isDirectory()) return `${n}/`;
      return `${n}: ${s.isSymbolicLink() ? readlinkSync(headsDir(w, n)) : readFileSync(headsDir(w, n), 'utf8')}`;
    }),
    HEAD: readFileSync(at(w, 'HEAD'), 'utf8'),
    packed: packedText(w),
    index: readFileSync(at(w, 'index')).toString('base64'),
    files: filesOf(w.repo),
    branches: git(w.repo, 'for-each-ref', '--format=%(objectname) %(refname)'),
  });

  /** The end every restore of these worlds must reach: main at the head, checked out clean, no second name left. */
  function atHead(w: World): void {
    expect(mainText(w.repo)).toBe(w.c1);
    expect(otherSpellings(w.repo)).toEqual([]);
    expect(readFileSync(at(w, 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n');
    expect(filesOf(w.repo)).toEqual(['a.txt: zero', 'b.txt: one']);
    expect(git(w.repo, 'status', '--porcelain')).toBe('');
  }

  test('Main at a hand commit beside a packed main at the head: HEAD comes back to main, the commit is kept', () => {
    const w = world();
    const hand = handOnMain(w);
    expect(readFileSync(at(w, 'HEAD'), 'utf8')).toBe('ref: refs/heads/Main\n');
    expect(run(w)).toEqual({ ok: true, told: [BACK, movedAside(hand)] });
    atHead(w);
    expect(strays(w)).toEqual(strayLines(hand));
    expect(readFileSync(aside(w, 'second-Main'), 'utf8')).toBe(`${hand}\n`);
  });

  test('a link where the folder for what is moved is to be: the name stays, HEAD as well, and nothing is moved behind the link', () => {
    const w = world();
    // So that the clean of .git finds nothing to move, and the name is the first.
    expect(restore(w.p, { now: () => NOW - 1 })).toEqual({ ok: true });
    const hand = handOnMain(w);
    mkdirSync(join(w.dir, 'elsewhere'));
    symlinkSync(join(w.dir, 'elsewhere'), at(w, `guard-restored-${NOW}`));
    expect(whyOf(run(w))).toContain(`.git/guard-restored-${NOW} is not a folder of its own`);
    expect(readdirSync(join(w.dir, 'elsewhere'))).toEqual([]);
    expect(readFileSync(headsDir(w, 'Main'), 'utf8')).toBe(`${hand}\n`);
    expect(readFileSync(at(w, 'HEAD'), 'utf8')).toBe('ref: refs/heads/Main\n');
    expect(restore(w.p, { now: () => NOW + 1 })).toEqual({ ok: true, told: [BACK, movedAside(hand)] });
    atHead(w);
  });

  // Without the force git says a branch of that name is there already: the disk answers for it with main's own file.
  test('git branch -M main Main, with a hand commit: the file becomes main again, the commit is kept', () => {
    const w = world();
    git(w.repo, 'branch', '-M', 'main', 'Main');
    const hand = commit(w.repo, 'hand.txt', 'hand');
    expect(readdirSync(headsDir(w))).toEqual(['Main']);
    expect(run(w)).toEqual({ ok: true, stray: strayOf(hand), told: [BACK, renamed(hand)] });
    atHead(w);
    expect(strays(w)).toEqual(strayLines(hand));
    expect(readFileSync(aside(w, 'second-Main'), 'utf8')).toBe(`${hand}\n`);
  });

  test('a loose main at the head and a packed Main at another commit: the packed line is cut and written aside', () => {
    const w = world();
    const hand = sideCommit(w);
    writePacked(w, [hand, 'refs/heads/Main']);
    expect(run(w)).toEqual({ ok: true, told: [movedAside(hand)] });
    atHead(w);
    expect(strays(w)).toEqual(strayLines(hand));
    expect(packedText(w)).not.toContain('refs/heads/Main');
    const kept = readdirSync(at(w, `guard-restored-${NOW}`)).map((n) => readFileSync(aside(w, n), 'utf8'));
    expect(kept.join('')).toContain(`${hand} refs/heads/Main\n`);
  });

  test('packed Main and MAIN at two commits beside main: two stray branches', () => {
    const w = world();
    const one = sideCommit(w, 'one.txt');
    const two = sideCommit(w, 'two.txt');
    writePacked(w, [two, 'refs/heads/MAIN'], [one, 'refs/heads/Main']);
    const r = run(w);
    expect(r).toMatchObject({ ok: true });
    const told = (r as { told?: string[] }).told;
    expect(told).toHaveLength(2);
    expect(told).toEqual(expect.arrayContaining([movedAside(one), movedAside(two, 'MAIN')]));
    atHead(w);
    expect(strays(w)).toEqual(strayLines(one, two));
  });

  test('only a packed Main at a hand commit: main is made before the line is cut', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    writePacked(w, [hand, 'refs/heads/Main']);
    unlinkSync(headsDir(w, 'main'));
    expect(run(w)).toEqual({ ok: true, stray: strayOf(hand), told: [mainMade('Main'), movedAside(hand)] });
    atHead(w);
    expect(strays(w)).toEqual(strayLines(hand));
    expect(packedText(w)).not.toContain('refs/heads/Main');
  });

  test.each<[string, (w: World, three: string) => void]>([
    ['no main anywhere', () => undefined],
    // git would write main through the symbolic Main into `other`.
    ['no main, and a file Main that is a symbolic ref', (w, three) => {
      git(w.repo, 'branch', 'other', three);
      writeFileSync(headsDir(w, 'Main'), 'ref: refs/heads/other\n');
    }],
  ])('two packed second names at two commits and %s: one becomes main, both commits are kept', (_name, plant) => {
    const w = world();
    const one = sideCommit(w, 'one.txt');
    const two = sideCommit(w, 'two.txt');
    const three = sideCommit(w, 'three.txt');
    writePacked(w, [two, 'refs/heads/MAIN'], [one, 'refs/heads/Main']);
    unlinkSync(headsDir(w, 'main'));
    plant(w, three);
    const symbolic = existsSync(headsDir(w, 'Main')) ? [movedAside()] : [];
    expect(run(w)).toEqual({ ok: true, stray: strayOf(two), told: [...symbolic, mainMade('MAIN'), movedAside(two, 'MAIN'), movedAside(one)] });
    expect(strays(w)).toEqual(strayLines(one, two));
    if (existsSync(headsDir(w, 'other'))) expect(branchAt(w, 'other')).toBe(three);
    atHead(w);
  });

  test('no main anywhere and a Main that holds no commit: it goes aside, and there is no main to restore', () => {
    const w = world();
    unlinkSync(headsDir(w, 'main'));
    writeFileSync(headsDir(w, 'Main'), 'not a hash\n');
    const why = whyOf(run(w));
    expect(why).toContain('refs/heads/main is not a commit');
    expect(readdirSync(headsDir(w))).toEqual([]);
    expect(readFileSync(aside(w, 'second-Main'), 'utf8')).toBe('not a hash\n');
    follow(w, why, `git update-ref --no-deref refs/heads/main ${w.c1}`);
    expect(run(w)).toEqual({ ok: true });
    atHead(w);
  });

  test.each<[string, (w: World) => void]>([
    ['on the branch side', (w) => git(w.repo, 'checkout', '-q', '-b', 'side')],
    ['detached', (w) => git(w.repo, 'checkout', '-q', '--detach')],
  ])('HEAD %s while a second name is there: refused as not on main, and nothing moves', (_name, leave) => {
    const w = world();
    handOnMain(w);
    leave(w);
    const was = snapshot(w);
    const why = whyOf(run(w));
    expect(why).toMatch(/^the checkout is not on main; .*main is unchanged$/);
    expect(snapshot(w)).toEqual(was);
    follow(w, why, 'git checkout main');
    expect(run(w)).toMatchObject({ ok: true });
    atHead(w);
  });

  test('HEAD detached and no second name: refused as not on main, and a second run after the step ends right', () => {
    const w = world();
    git(w.repo, 'checkout', '-q', '--detach');
    const why = whyOf(run(w));
    expect(why).toMatch(/^the checkout is not on main; .*main is unchanged$/);
    follow(w, why, 'git checkout main');
    expect(run(w)).toEqual({ ok: true });
    atHead(w);
  });

  test('main at one hand commit and Main at another, the checkout at Main: two stray branches, main at the head', () => {
    const w = world();
    const one = commit(w.repo, 'one.txt', 'one more');
    git(w.repo, 'pack-refs', '--all');
    git(w.repo, 'checkout', '-q', '-b', 'Main');
    const two = commit(w.repo, 'two.txt', 'two more');
    expect(run(w)).toEqual({ ok: true, stray: strayOf(one), told: [BACK, movedAside(two)] });
    atHead(w);
    expect(strays(w)).toEqual(strayLines(one, two));
  });

  test('the stray name of Main is taken at another commit: refused, and nothing moves', () => {
    const w = world();
    const hand = handOnMain(w);
    git(w.repo, 'branch', strayOf(hand), w.c0);
    const was = snapshot(w);
    expect(whyOf(run(w))).toContain(`${strayOf(hand)} already exists`);
    expect(snapshot(w)).toEqual(was);
  });

  test('the stray branch of Main is there already at that commit: it counts as made', () => {
    const w = world();
    const hand = handOnMain(w);
    git(w.repo, 'branch', strayOf(hand), hand);
    expect(run(w)).toEqual({ ok: true, told: [BACK, movedAside(hand)] });
    atHead(w);
  });

  test("main's own stray branch there already at that commit counts as made", () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    git(w.repo, 'branch', strayOf(hand), hand);
    expect(run(w)).toEqual({ ok: true, stray: strayOf(hand) });
    expect(mainText(w.repo)).toBe(w.c1);
    expect(branchAt(w, strayOf(hand))).toBe(hand);
  });

  const noCommit = (ref: string, id: string): string => `${ref} names ${id}, which is no commit in this repository, so there is nothing to keep; `;

  test.each<[string, (w: World) => string]>([
    ['a commit that is not there', () => 'd'.repeat(40)],
    ['a tree', (w) => git(w.repo, 'rev-parse', `${w.c1}^{tree}`)],
  ])('Main names %s: refused with the step, nothing moves, and after it a second run ends right', (_name, what) => {
    const w = world();
    git(w.repo, 'pack-refs', '--all');
    const id = what(w);
    writeFileSync(headsDir(w, 'Main'), `${id}\n`);
    const was = snapshot(w);
    const why = whyOf(run(w));
    expect(why).toContain(`${noCommit('refs/heads/Main', id)}move it aside with mv .git/refs/heads/Main .git/moved-Main`);
    expect(why).toMatch(/main is unchanged$/);
    expect(snapshot(w)).toEqual(was);
    execFileSync('/bin/mv', ['.git/refs/heads/Main', '.git/moved-Main'], { cwd: w.repo });
    expect(run(w)).toEqual({ ok: true });
    atHead(w);
  });

  test('a packed Main that names a commit that is not there: refused with the step for its line', () => {
    const w = world();
    const missing = 'd'.repeat(40);
    writePacked(w, [missing, 'refs/heads/Main']);
    const was = snapshot(w);
    expect(whyOf(run(w))).toContain(`${noCommit('refs/heads/Main', missing)}take its line out of .git/packed-refs`);
    expect(snapshot(w)).toEqual(was);
    writePacked(w);
    expect(run(w)).toEqual({ ok: true });
    atHead(w);
  });

  const asGitReads: [string, (id: string) => string][] = [
    ['no newline', (id) => id],
    ['capital letters and text after a space', (id) => `${id.toUpperCase()} more\n`],
    ['a null byte behind it', (id) => `${id}\0more\n`],
  ];

  test.each(asGitReads)('a Main file with %s holds a commit, as git reads it: kept on a stray branch', (_name, text) => {
    const w = world();
    const hand = sideCommit(w);
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(headsDir(w, 'Main'), text(hand));
    expect(run(w)).toEqual({ ok: true, told: [movedAside(hand)] });
    atHead(w);
    expect(strays(w)).toEqual(strayLines(hand));
    expect(readFileSync(aside(w, 'second-Main'), 'utf8')).toBe(text(hand));
  });

  test.each(asGitReads)('only a Main file with %s: main is written as git writes it, the bytes go aside', (_name, text) => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    unlinkSync(headsDir(w, 'main'));
    writeFileSync(headsDir(w, 'Main'), text(hand));
    expect(run(w)).toEqual({ ok: true, stray: strayOf(hand), told: [renamed(hand)] });
    atHead(w);
    expect(readFileSync(aside(w, 'second-Main'), 'utf8')).toBe(text(hand));
  });

  test('a run stopped behind the move, by a folder that may not be written: a second run ends right', () => {
    const w = world();
    git(w.repo, 'pack-refs', '--all');
    git(w.repo, 'checkout', '-q', '-b', 'Main');
    const hand = commit(w.repo, 'b.txt', 'hand');
    // The checkout's own folder, so that git cannot write the head's b.txt; .git stays open.
    chmodSync(w.repo, 0o555);
    let why: string;
    try {
      why = whyOf(run(w));
    } finally {
      chmodSync(w.repo, 0o755);
    }
    expect(why).toContain(`the branch Main was moved aside, its commit is on ${strayOf(hand)}`);
    expect(otherSpellings(w.repo)).toEqual([]);
    expect(readFileSync(at(w, 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n');
    expect(git(w.repo, 'status', '--porcelain')).not.toBe('');
    expect(run(w)).toEqual({ ok: true });
    atHead(w);
  });

  test.each([
    ['a symbolic ref', 'ref: refs/heads/other\n'],
    ['junk', 'not a hash\n'],
  ])('Main is %s: it goes aside as it is, with no stray branch', (_name, text) => {
    const w = world();
    git(w.repo, 'branch', 'other', w.c0);
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(headsDir(w, 'Main'), text);
    expect(run(w)).toEqual({ ok: true, told: [movedAside()] });
    expect(readFileSync(aside(w, 'second-Main'), 'utf8')).toBe(text);
    expect(branchAt(w, 'other')).toBe(w.c0);
    expect(strays(w)).toEqual([]);
    atHead(w);
  });

  // git reads through such a link, so the branch Main holds the commit in the file it leads to.
  test.each([
    ['its full path', (w: World) => join(w.dir, 'outside')],
    ['a path from its own folder', () => '../../../../outside'],
  ])('Main is a link to a file outside, by %s: its commit is kept, the link goes aside, the file stays', (_name, to) => {
    const w = world();
    const hand = sideCommit(w);
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(join(w.dir, 'outside'), `${hand}\n`);
    symlinkSync(to(w), headsDir(w, 'Main'));
    expect(holders(w, hand)).toBe('refs/heads/Main');
    expect(run(w)).toEqual({ ok: true, told: [movedAside(hand)] });
    expect(readlinkSync(aside(w, 'second-Main'))).toBe(to(w));
    expect(readFileSync(join(w.dir, 'outside'), 'utf8')).toBe(`${hand}\n`);
    expect(strays(w)).toEqual(strayLines(hand));
    atHead(w);
  });

  test('only a link Main, which leads to a file with a commit: main is a file of its own, the link goes aside', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    unlinkSync(headsDir(w, 'main'));
    writeFileSync(join(w.dir, 'outside'), `${hand}\n`);
    symlinkSync(join(w.dir, 'outside'), headsDir(w, 'Main'));
    expect(run(w)).toEqual({ ok: true, stray: strayOf(hand), told: [renamed(hand)] });
    expect(lstatSync(headsDir(w, 'main')).isFile()).toBe(true);
    expect(readlinkSync(aside(w, 'second-Main'))).toBe(join(w.dir, 'outside'));
    expect(readFileSync(join(w.dir, 'outside'), 'utf8')).toBe(`${hand}\n`);
    atHead(w);
  });

  // git would wait for a writer if it read the pipe, and so would restore.
  test('Main is a pipe: it goes aside, and nothing waits for it', () => {
    const w = world();
    git(w.repo, 'pack-refs', '--all');
    execFileSync('/usr/bin/mkfifo', [headsDir(w, 'Main')]);
    expect(run(w)).toEqual({ ok: true, told: [movedAside()] });
    expect(lstatSync(aside(w, 'second-Main')).isFIFO()).toBe(true);
    atHead(w);
  });

  test.each([
    ['refs/heads', 'Heads', 'the folder .git/refs/heads is spelled Heads; put it right with mv .git/refs/Heads .git/refs/heads', '.git/refs/heads', '.git/refs/Heads'],
    ['refs', 'Refs', 'the folder .git/refs is spelled Refs; put it right with mv .git/Refs .git/refs', '.git/refs', '.git/Refs'],
  ])('the folder .git/%s spelled %s: refused with the step, and a second run after it ends right', (_folder, _spelled, words, right, wrong) => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    renameSync(join(w.repo, right), join(w.repo, `${right}.aside`));
    renameSync(join(w.repo, `${right}.aside`), join(w.repo, wrong));
    const look = () => ({ git: readdirSync(at(w)).filter((n) => /^refs$/i.test(n)), refs: (readdirSync(at(w, 'refs'), { recursive: true }) as string[]).sort(), main: readFileSync(headsDir(w, 'main'), 'utf8'), files: filesOf(w.repo) });
    const was = look();
    const why = whyOf(run(w));
    expect(why).toContain(words);
    expect(why).toMatch(/main is unchanged$/);
    expect(look()).toEqual(was);
    execFileSync('/bin/mv', [wrong, right], { cwd: w.repo });
    expect(run(w)).toEqual({ ok: true, stray: strayOf(hand) });
    atHead(w);
  });

  test('a packed refs/Heads/main beside main is moved aside like any other second name', () => {
    const w = world();
    const hand = sideCommit(w);
    writePacked(w, [hand, 'refs/Heads/main']);
    const r = run(w);
    expect(r).toMatchObject({ ok: true, told: [movedAside(hand, 'refs/Heads/main')] });
    expect(packedText(w)).not.toContain('refs/Heads/');
    atHead(w);
    expect(strays(w)).toEqual(strayLines(hand));
  });

  test('a folder Main with a branch in it: refused with the step, and after it the branch is under the new name', () => {
    const w = world();
    git(w.repo, 'pack-refs', '--all');
    mkdirSync(headsDir(w, 'Main'));
    writeFileSync(headsDir(w, 'Main', 'topic'), `${w.c0}\n`);
    const was = snapshot(w);
    const why = whyOf(run(w));
    expect(why).toContain('refs/heads/Main is a folder; rename it, for example mv -n .git/refs/heads/Main .git/refs/heads/moved-main, and the branches in it keep their commits');
    expect(why).toMatch(/main is unchanged$/);
    expect(snapshot(w)).toEqual(was);
    follow(w, why, 'mv -n .git/refs/heads/Main .git/refs/heads/moved-main');
    expect(run(w)).toEqual({ ok: true });
    expect(branchAt(w, 'moved-main/topic')).toBe(w.c0);
    atHead(w);
  });

  // git lists the branches in such a folder, so moving the link aside would take them away.
  test.each(['Main', 'main'])('%s is a link to a folder with a branch in it: refused with the step, and after it the branch is under the new name', (name) => {
    const w = world();
    const hand = sideCommit(w);
    writePacked(w, [w.c1, 'refs/heads/main'], ...(name === 'main' ? [[w.c0, 'refs/heads/Main'] as [string, string]] : []));
    unlinkSync(headsDir(w, 'main'));
    mkdirSync(join(w.dir, 'far'));
    writeFileSync(join(w.dir, 'far', 'topic'), `${hand}\n`);
    symlinkSync(join(w.dir, 'far'), headsDir(w, name));
    expect(holders(w, hand)).toBe(`refs/heads/${name}/topic`);
    const why = whyOf(run(w));
    expect(why).toContain(`refs/heads/${name} is a folder; `);
    expect(why).toMatch(/main is unchanged$/);
    expect(holders(w, hand)).toBe(`refs/heads/${name}/topic`);
    follow(w, why, `mv -n .git/refs/heads/${name} .git/refs/heads/moved-main`);
    expect(run(w)).toMatchObject({ ok: true });
    expect(holders(w, hand)).toBe('refs/heads/moved-main/topic');
    atHead(w);
  });

  test('the step for a link to a folder does not write over a branch moved-main', () => {
    const w = world();
    const hand = sideCommit(w);
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(headsDir(w, 'moved-main'), `${hand}\n`);
    mkdirSync(join(w.dir, 'far'));
    symlinkSync(join(w.dir, 'far'), headsDir(w, 'Main'));
    follow(w, whyOf(run(w)), 'mv -n .git/refs/heads/Main .git/refs/heads/moved-main');
    expect(branchAt(w, 'moved-main')).toBe(hand);
  });

  test('Main is a link that leads nowhere: it goes aside', () => {
    const w = world();
    git(w.repo, 'pack-refs', '--all');
    symlinkSync(join(w.dir, 'nowhere'), headsDir(w, 'Main'));
    expect(run(w)).toEqual({ ok: true, told: [movedAside()] });
    expect(readlinkSync(aside(w, 'second-Main'))).toBe(join(w.dir, 'nowhere'));
    atHead(w);
  });

  test('refs/heads a link beside a packed second name: refused, and nothing moves', () => {
    const w = world();
    const hand = sideCommit(w);
    writePacked(w, [hand, 'refs/heads/Main']);
    renameSync(headsDir(w), join(w.dir, 'heads-real'));
    symlinkSync(join(w.dir, 'heads-real'), headsDir(w));
    const look = () => ({ heads: readdirSync(join(w.dir, 'heads-real')), main: readFileSync(headsDir(w, 'main'), 'utf8'), packed: packedText(w), HEAD: readFileSync(at(w, 'HEAD'), 'utf8'), branches: git(w.repo, 'for-each-ref', '--format=%(objectname) %(refname)') });
    const was = look();
    expect(whyOf(run(w))).toContain('.git/refs/heads is a link');
    expect(look()).toEqual(was);
  });

  test.each<[string, (w: World) => string]>([
    ['main', (w) => {
      const hand = sideCommit(w);
      writePacked(w, [hand, 'refs/heads/Main']);
      return hand;
    }],
    ['Main', handOnMain],
  ])('a changed file, the checkout at the commit of %s: refused as dirty, and a second run ends right', (_name, build) => {
    const w = world();
    const hand = build(w);
    writeFileSync(join(w.repo, 'a.txt'), 'edited');
    const why = whyOf(run(w));
    expect(why).toContain('the checkout is dirty');
    expect(why).toContain(`the branch Main was moved aside, its commit is on ${strayOf(hand)}`);
    expect(branchAt(w, strayOf(hand))).toBe(hand);
    writeFileSync(join(w.repo, 'a.txt'), 'zero');
    expect(run(w)).toEqual({ ok: true });
    atHead(w);
  });

  test('with no second name, restore leaves no folder in .git that was not there', () => {
    const w = world();
    // The pins as this repository's config has them, so that the clean has nothing to set aside.
    const lines = readFileSync(at(w, 'config'), 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith('['));
    const p = { ...w.p, configBaseline: lines.map((l) => `core\t${l}`) } as Pins;
    const before = readdirSync(at(w)).sort();
    expect(restore(p, { now: () => NOW })).toEqual({ ok: true });
    expect(readdirSync(at(w)).sort()).toEqual(before);
  });

  // ---- no commit is left without a branch ----

  const asStray: [string, (w: World, stray: string) => void, (stray: string) => string][] = [
    ['a symbolic ref to main', (w, stray) => writeFileSync(headsDir(w, stray), 'ref: refs/heads/main\n'), (s) => `mv -n .git/refs/heads/${s} .git/refs/heads/${s}-old`],
    ["a link to main's file", (w, stray) => symlinkSync('../main', headsDir(w, stray)), (s) => `mv -n .git/refs/heads/${s} .git/refs/heads/${s}-old`],
    ['a symbolic ref that leads nowhere', (w, stray) => writeFileSync(headsDir(w, stray), 'ref: refs/heads/none\n'), (s) => `mv -n .git/refs/heads/${s} .git/refs/heads/${s}-old`],
    ['a loose branch at another commit', (w, stray) => writeFileSync(headsDir(w, stray), `${w.c0}\n`), (s) => `git branch -m ${s} ${s}-old`],
    ['a packed branch at another commit', (w, stray) => writePacked(w, [w.c0, `refs/heads/${stray}`]), (s) => `git branch -m ${s} ${s}-old`],
    // Moved by hand, the folder would leave the branch's log behind, and git makes no branch where a log is in the way.
    ['a folder with a branch in it', (w, stray) => git(w.repo, 'branch', `${stray}/x`, w.c0), (s) => `git branch -m ${s}/x ${s}-old/x`],
    // There is no file or folder to move then, only a line in packed-refs.
    ['a packed folder with a branch in it', (w, stray) => {
      git(w.repo, 'branch', `${stray}/x`, w.c0);
      git(w.repo, 'pack-refs', '--all');
    }, (s) => `git branch -m ${s}/x ${s}-old/x`],
  ];

  // The first two would move with main, and the commit would be on no branch.
  test.each(asStray)('the stray branch is there already as %s: refused with the step, and a second run after it ends right', (_name, plant, step) => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    mkdirSync(headsDir(w, 'stray'));
    plant(w, strayOf(hand));
    const was = snapshot(w);
    const why = whyOf(run(w));
    expect(why).toContain(`${strayOf(hand)} already exists`);
    expect(why).toMatch(/main is unchanged$/);
    expect(snapshot(w)).toEqual(was);
    follow(w, why, step(strayOf(hand)));
    expect(run(w)).toEqual({ ok: true, stray: strayOf(hand) });
    expect(branchAt(w, strayOf(hand))).toBe(hand);
    atHead(w);
  });

  test('the stray branch is taken and so is the name the step gives as an example: the step writes over nothing', () => {
    const w = world();
    const three = sideCommit(w, 'three.txt');
    const hand = commit(w.repo, 'hand.txt', 'hand');
    git(w.repo, 'branch', strayOf(hand), w.c0);
    git(w.repo, 'branch', `${strayOf(hand)}-old`, three);
    const why = whyOf(run(w));
    expect(() => follow(w, why, `git branch -m ${strayOf(hand)} ${strayOf(hand)}-old`)).toThrow('already exists');
    expect(branchAt(w, `${strayOf(hand)}-old`)).toBe(three);
    git(w.repo, 'branch', '-m', strayOf(hand), 'another');
    expect(run(w)).toEqual({ ok: true, stray: strayOf(hand) });
    atHead(w);
  });

  test.each([
    ['a file', false],
    ['packed', true],
  ])('there is a branch called stray, %s: refused with the step, and a second run after it ends right', (_name, packed) => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    git(w.repo, 'branch', 'stray', w.c0);
    if (packed) git(w.repo, 'pack-refs', '--all');
    const was = snapshot(w);
    const why = whyOf(run(w));
    expect(why).toContain('the branch stray is in the way; rename it with git branch -m stray stray-old and run restore again');
    expect(snapshot(w)).toEqual(was);
    follow(w, why, 'git branch -m stray stray-old');
    expect(run(w)).toEqual({ ok: true, stray: strayOf(hand) });
    expect(branchAt(w, 'stray-old')).toBe(w.c0);
    atHead(w);
  });

  /** The move alone, with `change` done by someone else as soon as the first stray branch is made, or git was asked `after`. */
  function moveWhile(w: World, change: () => void, after = 'update-ref') {
    const moves = { told: [] as string[], mainMade: false, headMoved: false };
    let changed = false;
    const runner = (args: string[], input?: string): string => {
      const out = gitIn(w.repo, Buffer.from(input ?? ''), ...args);
      if (args[0] === after && !changed) {
        changed = true;
        change();
      }
      return out;
    };
    let why = 'moved';
    try {
      moveSecondNames({ repo: w.repo, git: runner, head: w.c1, time: NOW, moves });
    } catch (e) {
      why = (e as Error).message;
    }
    return { why, moves };
  }
  const CHANGED = 'refs/heads/Main changed while restore ran; run it again';

  test('the folder for what is moved becomes a link after HEAD was set back: it is looked at again, and nothing is moved behind the link', () => {
    const w = world();
    const hand = handOnMain(w);
    mkdirSync(join(w.dir, 'elsewhere'));
    const plant = (): void => {
      rmSync(at(w, `guard-restored-${NOW}`), { recursive: true, force: true });
      symlinkSync(join(w.dir, 'elsewhere'), at(w, `guard-restored-${NOW}`));
    };
    const { why, moves } = moveWhile(w, plant, 'symbolic-ref');
    expect(why).toBe(`.git/guard-restored-${NOW} is not a folder of its own`);
    expect(moves.told).toEqual([BACK]);
    expect(readdirSync(join(w.dir, 'elsewhere'))).toEqual([]);
    expect(readFileSync(headsDir(w, 'Main'), 'utf8')).toBe(`${hand}\n`);
  });

  test('Main gets another commit after its first was kept: it stays where it is, and a second run ends right', () => {
    const w = world();
    const one = sideCommit(w, 'one.txt');
    const two = sideCommit(w, 'two.txt');
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(headsDir(w, 'Main'), `${one}\n`);
    const { why, moves } = moveWhile(w, () => writeFileSync(headsDir(w, 'Main'), `${two}\n`));
    expect(why).toBe(CHANGED);
    expect(moves.told).toEqual([]);
    expect(readdirSync(headsDir(w))).toContain('Main');
    expect(readFileSync(headsDir(w, 'Main'), 'utf8')).toBe(`${two}\n`);
    expect(restore(w.p, { now: () => NOW + 1 })).toEqual({ ok: true, told: [movedAside(two)] });
    expect(strays(w)).toEqual(strayLines(one, two));
    atHead(w);
  });

  test('the file a link Main leads to gets another commit after the first was kept: the link goes back', () => {
    const w = world();
    const one = sideCommit(w, 'one.txt');
    const two = sideCommit(w, 'two.txt');
    git(w.repo, 'pack-refs', '--all');
    const outside = join(w.dir, 'outside');
    writeFileSync(outside, `${one}\n`);
    symlinkSync(outside, headsDir(w, 'Main'));
    expect(moveWhile(w, () => writeFileSync(outside, `${two}\n`)).why).toBe(CHANGED);
    expect(readlinkSync(headsDir(w, 'Main'))).toBe(outside);
    expect(restore(w.p, { now: () => NOW + 1 })).toMatchObject({ ok: true });
    expect(strays(w)).toEqual(strayLines(one, two));
    atHead(w);
  });

  test('only a Main, which gets another commit after its first was kept: it stays, and a second run ends right', () => {
    const w = world();
    const one = sideCommit(w, 'one.txt');
    const two = commit(w.repo, 'two.txt', 'two');
    unlinkSync(headsDir(w, 'main'));
    writeFileSync(headsDir(w, 'Main'), `${one}\n`);
    const { why, moves } = moveWhile(w, () => writeFileSync(headsDir(w, 'Main'), `${two}\n`));
    expect(why).toBe(CHANGED);
    expect(moves).toMatchObject({ told: [], mainMade: false });
    expect(readdirSync(headsDir(w)).sort()).toEqual(['Main', 'stray']);
    expect(readFileSync(headsDir(w, 'Main'), 'utf8')).toBe(`${two}\n`);
    expect(restore(w.p, { now: () => NOW + 1 })).toMatchObject({ ok: true });
    expect(strays(w)).toEqual(strayLines(one, two));
    atHead(w);
  });

  test.each<[string, string, (w: World, one: string, two: string) => void]>([
    ['its line names another commit', 'refs/heads/Main', (w, _one, two) => writePacked(w, [two, 'refs/heads/Main'])],
    ['another second name is packed', 'refs/heads/MAIN', (w, one, two) => writePacked(w, [two, 'refs/heads/MAIN'], [one, 'refs/heads/Main'])],
  ])('a packed Main is kept, and then %s: nothing is cut, and a second run ends right', (_name, ref, change) => {
    const w = world();
    const one = sideCommit(w, 'one.txt');
    const two = sideCommit(w, 'two.txt');
    writePacked(w, [one, 'refs/heads/Main']);
    let then = '';
    const { why, moves } = moveWhile(w, () => {
      change(w, one, two);
      then = packedText(w);
    });
    expect(why).toBe(`${ref} changed while restore ran; run it again`);
    expect(moves.told).toEqual([]);
    expect(packedText(w)).toBe(then);
    expect(existsSync(at(w, 'packed-refs.lock'))).toBe(false);
    expect(restore(w.p, { now: () => NOW + 1 })).toMatchObject({ ok: true });
    expect(strays(w)).toEqual(strayLines(one, two));
    atHead(w);
  });

  test('a packed Main whose hash is in capital letters, and one name packed twice: every commit is kept', () => {
    const w = world();
    const one = sideCommit(w, 'one.txt');
    const two = sideCommit(w, 'two.txt');
    const three = sideCommit(w, 'three.txt');
    writePacked(w, [two, 'refs/heads/MAIN'], [one.toUpperCase(), 'refs/heads/Main'], [three, 'refs/heads/Main']);
    const r = run(w);
    expect(r).toMatchObject({ ok: true });
    expect((r as { told: string[] }).told).toEqual([movedAside(two, 'MAIN'), movedAside(one), movedAside(three)]);
    expect(strays(w)).toEqual(strayLines(one, two, three));
    atHead(w);
  });

  // ---- packed-refs is written as git writes it ----

  const locked = (file: string): string => `.git/${file}.lock is there: another git is at work, or one was cut short; when none runs, remove it and run restore again`;

  test("git's lock on packed-refs is there: the line stays, the lock is left alone, and once it is gone a second run ends right", () => {
    const w = world();
    const hand = sideCommit(w);
    writePacked(w, [hand, 'refs/heads/Main']);
    writeFileSync(at(w, 'packed-refs.lock'), 'of another git');
    const was = packedText(w);
    const why = whyOf(run(w));
    expect(why).toContain(locked('packed-refs'));
    expect(why).not.toContain('was moved aside');
    expect(packedText(w)).toBe(was);
    expect(readFileSync(at(w, 'packed-refs.lock'), 'utf8')).toBe('of another git');
    unlinkSync(at(w, 'packed-refs.lock'));
    expect(restore(w.p, { now: () => NOW + 1 })).toMatchObject({ ok: true });
    atHead(w);
  });

  test("git's lock on packed-refs is there and replacements are packed: refused before anything changes", () => {
    const w = world();
    git(w.repo, 'replace', w.c0, w.c1);
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(at(w, 'packed-refs.lock'), '');
    const look = () => ({ git: readdirSync(at(w)).sort(), config: readFileSync(at(w, 'config'), 'utf8'), packed: packedText(w) });
    const was = look();
    expect(run(w)).toEqual({ ok: false, why: locked('packed-refs') });
    expect(look()).toEqual(was);
    unlinkSync(at(w, 'packed-refs.lock'));
    expect(run(w)).toEqual({ ok: true });
    expect(packedText(w)).not.toContain('refs/replace/');
  });

  test("git's lock on packed-refs is there and nothing is to be cut: it is not in the way", () => {
    const w = world();
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(at(w, 'packed-refs.lock'), '');
    expect(run(w)).toEqual({ ok: true });
  });

  test('a packed branch whose name is in another encoding keeps its bytes when lines are cut', () => {
    const w = world();
    const hand = sideCommit(w);
    const odd = Buffer.concat([Buffer.from(`${w.c0} refs/heads/caf`), Buffer.from([0xe9]), Buffer.from('\n')]);
    writeFileSync(at(w, 'packed-refs'), Buffer.concat([Buffer.from(`${hand} refs/heads/Main\n`), odd, Buffer.from(`${w.c0} refs/replace/${w.c1}\n`)]));
    expect(run(w)).toMatchObject({ ok: true });
    expect(readFileSync(at(w, 'packed-refs')).equals(odd)).toBe(true);
    atHead(w);
  });

  // ---- a refusal tells what has moved, and leaves the head on a branch ----

  test('Main at the head goes aside and the checkout is dirty: the head gets a stray branch, and that is told', () => {
    const w = world();
    git(w.repo, 'reset', '-q', '--hard', w.c0);
    writePacked(w, [w.c1, 'refs/heads/Main']);
    writeFileSync(join(w.repo, 'a.txt'), 'edited');
    const why = whyOf(run(w));
    expect(why).toMatch(/^the checkout is dirty; .*main is unchanged; the branch Main was moved aside; /);
    expect(why).toContain(`; the head is kept on ${strayOf(w.c1)}`);
    expect(holders(w, w.c1)).toBe(`refs/heads/${strayOf(w.c1)}`);
    writeFileSync(join(w.repo, 'a.txt'), 'zero');
    expect(run(w)).toEqual({ ok: true });
    atHead(w);
  });

  test('Main at the head goes aside and main is put back after a failed read-tree: the head gets a stray branch', () => {
    const w = world();
    const hand = commit(w.repo, 'b.txt', 'hand');
    writePacked(w, [w.c1, 'refs/heads/Main']);
    chmodSync(w.repo, 0o555);
    let why: string;
    try {
      why = whyOf(run(w));
    } finally {
      chmodSync(w.repo, 0o755);
    }
    expect(why).toContain(`main is unchanged; the branch Main was moved aside; the head is kept on ${strayOf(w.c1)}`);
    expect(mainText(w.repo)).toBe(hand);
    expect(strays(w)).toEqual(strayLines(w.c1));
    expect(run(w)).toEqual({ ok: true, stray: strayOf(hand) });
    atHead(w);
  });

  test('a refusal behind the move tells that HEAD was set back, and where the commit is', () => {
    const w = world();
    const hand = handOnMain(w);
    writeFileSync(join(w.repo, 'a.txt'), 'edited');
    expect(whyOf(run(w))).toBe(`${DIRTY}; the .git folder was cleaned and main is unchanged; HEAD was set back to main; the branch Main was moved aside, its commit is on ${strayOf(hand)}`);
  });

  test('a refusal behind the move of a Main with no commit tells that it was moved aside', () => {
    const w = world();
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(headsDir(w, 'Main'), 'not a hash\n');
    writeFileSync(join(w.repo, 'a.txt'), 'edited');
    expect(whyOf(run(w))).toBe(`${DIRTY}; the .git folder was cleaned and main is unchanged; the branch Main was moved aside`);
  });

  test('a dirty checkout whose changes are committed, as the refusal says: the commit is kept on a stray branch', () => {
    const w = world();
    const hand = handOnMain(w);
    writeFileSync(join(w.repo, 'a.txt'), 'edited');
    const why = whyOf(run(w));
    expect(why).toContain(DIRTY);
    git(w.repo, 'commit', '-q', '-a', '-m', 'edited');
    const edited = git(w.repo, 'rev-parse', 'HEAD');
    expect(run(w)).toEqual({ ok: true, stray: strayOf(edited) });
    expect(git(w.repo, 'show', `${edited}:a.txt`)).toBe('edited');
    expect(strays(w)).toEqual(strayLines(hand, edited));
    atHead(w);
  });

  test.each<[string, string, (w: World, hand: string) => void]>([
    ['a file', 'the branch Main was renamed to main', (w, hand) => writeFileSync(headsDir(w, 'Main'), `${hand}\n`)],
    ['packed', 'main was made at the commit of the branch Main; the branch Main was moved aside', (w, hand) => writePacked(w, [hand, 'refs/heads/Main'])],
  ])('only a Main, %s, and a dirty checkout: the refusal tells that it became main, not that main is unchanged', (_name, told, plant) => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    unlinkSync(headsDir(w, 'main'));
    plant(w, hand);
    writeFileSync(join(w.repo, 'a.txt'), 'edited');
    const why = whyOf(run(w));
    expect(why).toContain(`${DIRTY}; the .git folder was cleaned; ${told}`);
    expect(why).not.toContain('main is unchanged');
    expect(mainText(w.repo)).toBe(hand);
    writeFileSync(join(w.repo, 'a.txt'), 'zero');
    expect(run(w)).toMatchObject({ ok: true });
    atHead(w);
  });

  test('only a packed Main, and its line cannot be cut: the refusal tells that main was made, and a second run ends right', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    unlinkSync(headsDir(w, 'main'));
    writePacked(w, [hand, 'refs/heads/Main']);
    writeFileSync(at(w, 'packed-refs.lock'), '');
    const why = whyOf(run(w));
    expect(why).toBe(`${locked('packed-refs')}; the .git folder was cleaned; main was made at the commit of the branch Main`);
    unlinkSync(at(w, 'packed-refs.lock'));
    expect(restore(w.p, { now: () => NOW + 1 })).toMatchObject({ ok: true });
    expect(strays(w)).toEqual(strayLines(hand));
    atHead(w);
  });

  test('Main at the head and checked out, beside a packed main: that both moved is told when all goes well', () => {
    const w = world();
    git(w.repo, 'pack-refs', '--all');
    git(w.repo, 'checkout', '-q', '-b', 'Main');
    expect(run(w)).toEqual({ ok: true, told: [BACK, movedAside()] });
    expect(strays(w)).toEqual([]);
    atHead(w);
  });

  // The guard takes a notice only when it has read `from` itself, or when that is the head. With no main there it read
  // nothing at all.
  test.each<[string, (w: World, hand: string) => void, boolean]>([
    ['main at a hand commit: from that commit', () => undefined, true],
    ['a file Main that became main: from the head', (w) => git(w.repo, 'branch', '-M', 'main', 'Main'), false],
    ['a packed Main that became main: from the head', (w, hand) => {
      writePacked(w, [hand, 'refs/heads/Main']);
      unlinkSync(headsDir(w, 'main'));
    }, false],
  ])('the notice for the guard, %s', (_name, plant, fromHand) => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    plant(w, hand);
    expect(run(w)).toMatchObject({ ok: true, stray: strayOf(hand) });
    expect(JSON.parse(readFileSync(join(w.inbox, `restore-${NOW}.notice`), 'utf8'))).toEqual({ kind: 'restore', project: w.p.project, from: fromHand ? hand : w.c1, to: w.c1, stray: strayOf(hand), time: NOW });
  });

  // ---- a linked worktree that stands on a second name ----

  /** A worktree on Main with a commit of its own, a changed file and a new one. Returns its path. */
  function worktreeOnMain(w: World): string {
    git(w.repo, 'pack-refs', '--all');
    git(w.repo, 'worktree', 'add', '-q', '-b', 'Main', join(w.dir, 'wt'));
    const wt = git(join(w.dir, 'wt'), 'rev-parse', '--show-toplevel');
    commit(wt, 'one.txt', 'one more');
    writeFileSync(join(wt, 'a.txt'), 'edited');
    writeFileSync(join(wt, 'new.txt'), 'new');
    return wt;
  }
  const standsOn = (where: string, ref = 'refs/heads/Main'): string =>
    `the worktree at ${where} stands on ${ref}; in it, run for example git checkout -b main-old, and run restore again; the .git folder was cleaned and main is unchanged`;
  const admin = (w: World, ...parts: string[]): string => at(w, 'worktrees', 'wt', ...parts);

  test.each<[string, (w: World) => void]>([
    ['a packed main and a file Main', () => undefined],
    ['a file main and a packed Main', (w) => {
      git(w.repo, 'pack-refs', '--all');
      writeFileSync(headsDir(w, 'main'), `${w.c1}\n`);
    }],
  ])('a linked worktree on Main, with %s: refused with the step, which loses nothing, and its next commit then moves neither', (_name, plant) => {
    const w = world();
    const wt = worktreeOnMain(w);
    const one = branchAt(w, 'Main');
    plant(w);
    const was = snapshot(w);
    const files = filesOf(wt);
    expect(whyOf(run(w))).toBe(standsOn(wt));
    expect(snapshot(w)).toEqual(was);
    git(wt, 'checkout', '-q', '-b', 'main-old');
    expect(run(w)).toEqual({ ok: true, told: [movedAside(one)] });
    expect(filesOf(wt)).toEqual(files);
    expect(holders(w, one)).toContain(strayOf(one));
    const before = branchAt(w, 'main-old');
    const next = commit(wt, 'next.txt', 'next');
    expect(git(wt, 'rev-parse', 'HEAD^')).toBe(before);
    expect(branchAt(w, 'main-old')).toBe(next);
    atHead(w);
  });

  // The disk finds the file Main under that spelling too.
  test('a linked worktree on MAIN while Main is there: refused as well', () => {
    const w = world();
    const wt = worktreeOnMain(w);
    writeFileSync(admin(w, 'HEAD'), 'ref: refs/heads/MAIN\n');
    expect(whyOf(run(w))).toBe(standsOn(wt, 'refs/heads/MAIN'));
  });

  test.each<[string, (w: World) => void, (w: World) => string]>([
    ['from its own folder in .git', (w) => writeFileSync(admin(w, 'gitdir'), '../../../../wt/.git\n'), (w) => join(w.dir, 'wt')],
    ['with an escape character in it', (w) => {
      renameSync(join(w.dir, 'wt'), join(w.dir, 'w\u001bt'));
      writeFileSync(admin(w, 'gitdir'), `${join(w.dir, 'w\u001bt')}/.git\n`);
    }, (w) => `"${w.dir}/w\\u001bt"`],
    ['that is not there', (w) => unlinkSync(admin(w, 'gitdir')), () => '.git/worktrees/wt'],
    ['that is no path to a .git', (w) => writeFileSync(admin(w, 'gitdir'), '\n'), () => '.git/worktrees/wt'],
    ['in a file that is a link', (w) => {
      renameSync(admin(w, 'gitdir'), join(w.dir, 'far'));
      symlinkSync(join(w.dir, 'far'), admin(w, 'gitdir'));
    }, () => '.git/worktrees/wt'],
  ])('a linked worktree on Main with a path %s: it is still named', (_name, plant, where) => {
    const w = world();
    worktreeOnMain(w);
    plant(w);
    expect(whyOf(run(w))).toBe(standsOn(where(w)));
  });

  // git finds main's own file under the name Main and makes no second one, so each commit in the worktree moves main.
  test('a linked worktree on Main beside a file main, with no second name: refused with the step, which loses nothing, and its next commit then leaves main alone', () => {
    const w = world();
    const wt = join(w.dir, 'wt');
    git(w.repo, 'worktree', 'add', '-q', wt, 'Main');
    const one = commit(wt, 'one.txt', 'one more');
    writeFileSync(join(wt, 'a.txt'), 'edited');
    expect(readdirSync(headsDir(w))).toEqual(['main']);
    expect(mainText(w.repo)).toBe(one);
    const was = snapshot(w);
    const files = filesOf(wt);
    expect(whyOf(run(w))).toBe(standsOn(wt));
    expect(snapshot(w)).toEqual(was);
    git(wt, 'checkout', '-b', 'main-old');
    expect(run(w)).toEqual({ ok: true, stray: strayOf(one) });
    atHead(w);
    expect(filesOf(wt)).toEqual(files);
    expect(git(wt, 'status', '--porcelain')).toBe('M a.txt');
    const next = commit(wt, 'next.txt', 'next');
    expect(branchAt(w, 'main-old')).toBe(next);
    expect(git(wt, 'rev-parse', 'HEAD^')).toBe(one);
    atHead(w);
  });

  const notThere = (where: string): string =>
    `the worktree at ${where} stands on refs/heads/Main; its folder is not there: if its disk is not mounted, mount it; if it was moved, run git worktree repair and its new path; if it was deleted, run git worktree prune, after git worktree unlock and its path if it is locked, and run restore again; the .git folder was cleaned and main is unchanged`;

  test.each([
    ['deleted', false],
    ['locked and then deleted', true],
  ])('a linked worktree on Main whose folder was %s: refused with the steps, and a second run after them ends right', (_name, locked) => {
    const w = world();
    const wt = worktreeOnMain(w);
    const one = branchAt(w, 'Main');
    if (locked) git(w.repo, 'worktree', 'lock', wt);
    rmSync(wt, { recursive: true });
    const why = whyOf(run(w));
    expect(why).toBe(notThere(wt));
    if (locked) git(w.repo, 'worktree', 'unlock', wt);
    follow(w, why, 'git worktree prune');
    expect(run(w)).toEqual({ ok: true, told: [movedAside(one)] });
    expect(strays(w)).toEqual(strayLines(one));
    atHead(w);
  });

  // What is staged there is only in the worktree's own folder in .git, which a prune would remove. Something else may
  // stand at the old path by now.
  test('a linked worktree on Main whose folder was moved by hand: the steps keep what is staged there, and end right', () => {
    const w = world();
    const wt = worktreeOnMain(w);
    const one = branchAt(w, 'Main');
    git(wt, 'add', 'a.txt');
    const moved = join(w.dir, 'moved');
    renameSync(wt, moved);
    mkdirSync(wt);
    expect(whyOf(run(w))).toBe(notThere(wt));
    git(w.repo, 'worktree', 'repair', moved);
    expect(whyOf(run(w))).toBe(standsOn(moved));
    git(moved, 'checkout', '-q', '-b', 'main-old');
    expect(run(w)).toEqual({ ok: true, told: [movedAside(one)] });
    expect(git(moved, 'diff', '--cached', '--name-only')).toBe('a.txt');
    expect(git(moved, 'show', ':a.txt')).toBe('edited');
    atHead(w);
  });

  test.each<[string, (w: World) => void]>([
    ['on another branch', () => undefined],
    ['detached', (w) => writeFileSync(admin(w, 'HEAD'), `${w.c0}\n`)],
    ['with no HEAD', (w) => unlinkSync(admin(w, 'HEAD'))],
    ['whose HEAD is a folder', (w) => {
      unlinkSync(admin(w, 'HEAD'));
      mkdirSync(admin(w, 'HEAD'));
    }],
    ['and a file among the worktrees', (w) => writeFileSync(at(w, 'worktrees', '.DS_Store'), '')],
  ])('a linked worktree %s is not in the way', (_name, plant) => {
    const w = world();
    git(w.repo, 'worktree', 'add', '-q', '-b', 'topic', join(w.dir, 'wt'));
    plant(w);
    const hand = handOnMain(w);
    expect(run(w)).toEqual({ ok: true, told: [BACK, movedAside(hand)] });
    atHead(w);
  });

  // ---- every state has a way out ----

  test.each<[string, (w: World) => void]>([
    ['a symbolic ref', (w) => writeFileSync(headsDir(w, 'Main'), 'ref: refs/heads/other\n')],
    ['a link git takes for a symbolic ref', (w) => symlinkSync('refs/heads/other', headsDir(w, 'Main'))],
  ])('HEAD and the checkout on a Main that is %s: restored from the commit it leads to, with no stray branch', (_name, plant) => {
    const w = world();
    const hand = sideCommit(w);
    git(w.repo, 'branch', 'other', hand);
    git(w.repo, 'checkout', '-q', 'other');
    git(w.repo, 'pack-refs', '--all');
    plant(w);
    writeFileSync(at(w, 'HEAD'), 'ref: refs/heads/Main\n');
    expect(git(w.repo, 'rev-parse', 'HEAD')).toBe(hand);
    expect(run(w)).toEqual({ ok: true, told: [BACK, movedAside()] });
    expect(strays(w)).toEqual([]);
    expect(branchAt(w, 'other')).toBe(hand);
    atHead(w);
  });

  test('a folder where main should be, and a packed Main: refused with the step, and a second run after it ends right', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    writePacked(w, [hand, 'refs/heads/Main']);
    unlinkSync(headsDir(w, 'main'));
    mkdirSync(headsDir(w, 'main'));
    const was = snapshot(w);
    const why = whyOf(run(w));
    expect(why).toContain('refs/heads/main is a folder; rename it, for example mv -n .git/refs/heads/main .git/refs/heads/moved-main, and the branches in it keep their commits');
    expect(why).toMatch(/main is unchanged$/);
    expect(snapshot(w)).toEqual(was);
    follow(w, why, 'mv -n .git/refs/heads/main .git/refs/heads/moved-main');
    expect(run(w)).toMatchObject({ ok: true });
    expect(strays(w)).toEqual(strayLines(hand));
    atHead(w);
  });

  test('no folder refs/heads, with main and Main both packed: restored', () => {
    const w = world();
    const hand = sideCommit(w);
    writePacked(w, [hand, 'refs/heads/Main'], [w.c1, 'refs/heads/main']);
    unlinkSync(headsDir(w, 'main'));
    rmdirSync(headsDir(w));
    expect(run(w)).toEqual({ ok: true, told: [movedAside(hand)] });
    expect(strays(w)).toEqual(strayLines(hand));
    atHead(w);
  });

  test('HEAD and the checkout on a Main with a second hard link: its commit is kept, and the other link stays as it is', () => {
    const w = world();
    const hand = handOnMain(w);
    linkSync(headsDir(w, 'Main'), join(w.dir, 'outside'));
    expect(run(w)).toEqual({ ok: true, told: [BACK, movedAside(hand)] });
    expect(readFileSync(join(w.dir, 'outside'), 'utf8')).toBe(`${hand}\n`);
    expect(strays(w)).toEqual(strayLines(hand));
    atHead(w);
  });

  test('only a Main with a second hard link: main is a file of its own', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    unlinkSync(headsDir(w, 'main'));
    writeFileSync(headsDir(w, 'Main'), `${hand}\n`);
    linkSync(headsDir(w, 'Main'), join(w.dir, 'outside'));
    expect(run(w)).toMatchObject({ ok: true, stray: strayOf(hand) });
    expect(readFileSync(join(w.dir, 'outside'), 'utf8')).toBe(`${hand}\n`);
    expect(statSync(headsDir(w, 'main')).nlink).toBe(1);
    atHead(w);
  });

  test('a symbolic Main with the checkout at its commit, the first run stopped behind the move: a second run ends right', () => {
    const w = world();
    const hand = commit(w.repo, 'b.txt', 'hand');
    git(w.repo, 'branch', 'other', hand);
    git(w.repo, 'reset', '-q', '--hard', w.c1);
    git(w.repo, 'checkout', '-q', 'other');
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(headsDir(w, 'Main'), 'ref: refs/heads/other\n');
    writeFileSync(at(w, 'HEAD'), 'ref: refs/heads/Main\n');
    chmodSync(w.repo, 0o555);
    let why: string;
    try {
      why = whyOf(run(w));
    } finally {
      chmodSync(w.repo, 0o755);
    }
    expect(why).toContain('HEAD was set back to main; the branch Main was moved aside');
    expect(run(w)).toEqual({ ok: true });
    atHead(w);
  });

  test('main at a hand commit and a clean checkout at the head: restored', () => {
    const w = world();
    const hand = sideCommit(w);
    git(w.repo, 'update-ref', 'refs/heads/main', hand);
    expect(run(w)).toEqual({ ok: true, stray: strayOf(hand) });
    expect(strays(w)).toEqual(strayLines(hand));
    atHead(w);
  });

  test('main is a symbolic ref to a packed Main: the commit is kept, and a run after the step ends right', () => {
    const w = world();
    const hand = sideCommit(w);
    writePacked(w, [hand, 'refs/heads/Main']);
    writeFileSync(headsDir(w, 'main'), 'ref: refs/heads/Main\n');
    const why = whyOf(run(w));
    expect(why).toContain('refs/heads/main is a symbolic ref');
    expect(holders(w, hand)).toContain(strayOf(hand));
    follow(w, why, `git update-ref --no-deref refs/heads/main ${w.c1}`);
    expect(run(w)).toEqual({ ok: true });
    expect(strays(w)).toEqual(strayLines(hand));
    atHead(w);
  });

  test('main is a symbolic ref to another branch: the step leaves that branch where it is', () => {
    const w = world();
    const hand = sideCommit(w);
    git(w.repo, 'branch', 'other', hand);
    writeFileSync(headsDir(w, 'main'), 'ref: refs/heads/other\n');
    follow(w, whyOf(run(w)), `git update-ref --no-deref refs/heads/main ${w.c1}`);
    expect(run(w)).toEqual({ ok: true });
    expect(branchAt(w, 'other')).toBe(hand);
    atHead(w);
  });

  test('a clean of .git that fails in the middle is told as cleaned', () => {
    const w = world();
    writeFileSync(at(w, 'info', 'grafts'), `${w.c1}\n`);
    // A folder where the file is to go. The config, which comes before it, is mended by then.
    mkdirSync(aside(w, 'grafts'), { recursive: true });
    expect(whyOf(run(w))).toMatch(/; the \.git folder was cleaned and main is unchanged$/);
    expect(existsSync(aside(w, 'config'))).toBe(true);
    expect(restore(w.p, { now: () => NOW + 1 })).toEqual({ ok: true });
  });

  test('a Main that may not be read: refused with the step, and a second run after it keeps its commit', () => {
    const w = world();
    const hand = sideCommit(w);
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(headsDir(w, 'Main'), `${hand}\n`, { mode: 0o000 });
    const why = whyOf(run(w));
    expect(why).toContain('refs/heads/Main cannot be read');
    expect(why).not.toContain('move it aside');
    expect(why).toMatch(/main is unchanged$/);
    follow(w, why, 'chmod u+r .git/refs/heads/Main');
    expect(run(w)).toEqual({ ok: true, told: [movedAside(hand)] });
    atHead(w);
  });

  // chmod helps only where reading was refused.
  test('a Main that is too big: refused with the step to move it out, and after it a second run ends right', () => {
    const w = world();
    const hand = sideCommit(w);
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(headsDir(w, 'Main'), `${hand}\n`);
    truncateSync(headsDir(w, 'Main'), 17 * 1024 * 1024);
    const why = whyOf(run(w));
    const kept = `kept-${hand.slice(0, 12)}`;
    expect(why).toContain(`refs/heads/Main cannot be read (it is too big); keep its commit with git branch ${kept} ${hand}, then move .git/refs/heads/Main out of the .git folder, and run restore again`);
    expect(why).not.toContain('chmod');
    expect(why).toMatch(/main is unchanged$/);
    follow(w, why, `git branch ${kept} ${hand}`);
    renameSync(headsDir(w, 'Main'), join(w.dir, 'moved-out'));
    expect(run(w)).toEqual({ ok: true });
    expect(branchAt(w, kept)).toBe(hand);
    atHead(w);
  });

  test.each<[string, string]>([
    ['starts with zeros only', ''],
    ['names a commit that git has not', `${'e'.repeat(40)}\n`],
  ])('a Main that is too big and %s: no branch is named', (_name, text) => {
    const w = world();
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(headsDir(w, 'Main'), text);
    truncateSync(headsDir(w, 'Main'), 17 * 1024 * 1024);
    const why = whyOf(run(w));
    expect(why).toContain('refs/heads/Main cannot be read (it is too big); move .git/refs/heads/Main out of the .git folder, and run restore again');
    expect(why).not.toContain('git branch');
  });

  // git reads the commit through such a link, so the step has to keep it there too.
  test('a Main that is a link to a file that is too big: the commit behind it is kept by the step, and after it a second run ends right', () => {
    const w = world();
    const hand = sideCommit(w);
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(join(w.dir, 'far'), `${hand}\n`);
    truncateSync(join(w.dir, 'far'), 17 * 1024 * 1024);
    symlinkSync(join(w.dir, 'far'), headsDir(w, 'Main'));
    const kept = `kept-${hand.slice(0, 12)}`;
    const why = whyOf(run(w));
    expect(why).toContain(`keep its commit with git branch ${kept} ${hand}, then move .git/refs/heads/Main out of the .git folder`);
    follow(w, why, `git branch ${kept} ${hand}`);
    renameSync(headsDir(w, 'Main'), join(w.dir, 'moved-out'));
    expect(run(w)).toEqual({ ok: true });
    expect(branchAt(w, kept)).toBe(hand);
  });

  test.each<[string, (w: World, hand: string, kept: string) => void, string | null]>([
    ['stands at that commit', (w, hand, kept) => git(w.repo, 'branch', kept, hand), null],
    [
      'stands elsewhere, as does the next',
      (w, _hand, kept) => {
        git(w.repo, 'branch', kept, w.c0);
        git(w.repo, 'branch', `${kept}-2`, w.c0);
      },
      '-3',
    ],
    ['is a folder of branches', (w, _hand, kept) => git(w.repo, 'branch', `${kept}/topic`, w.c0), '-2'],
  ])('a Main that is too big, where the name for its commit %s: the step keeps it all the same', (_name, plant, more) => {
    const w = world();
    const hand = sideCommit(w);
    const kept = `kept-${hand.slice(0, 12)}`;
    plant(w, hand, kept);
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(headsDir(w, 'Main'), `${hand}\n`);
    truncateSync(headsDir(w, 'Main'), 17 * 1024 * 1024);
    const why = whyOf(run(w));
    const name = `${kept}${more ?? ''}`;
    if (more === null) expect(why).not.toContain('git branch');
    else follow(w, why, `git branch ${name} ${hand}`);
    expect(why).toContain('move .git/refs/heads/Main out of the .git folder, and run restore again');
    renameSync(headsDir(w, 'Main'), join(w.dir, 'moved-out'));
    expect(run(w)).toEqual({ ok: true });
    expect(branchAt(w, name)).toBe(hand);
  });

  test('a Main that is a link to a folder is not told to be made readable', () => {
    const w = world();
    git(w.repo, 'pack-refs', '--all');
    mkdirSync(join(w.dir, 'far'));
    symlinkSync(join(w.dir, 'far'), headsDir(w, 'Main'));
    const why = whyOf(run(w));
    expect(why).toContain('refs/heads/Main is a folder; rename it');
    expect(why).not.toContain('chmod');
  });

  test.each<[string, string, (w: World, tag: string) => void]>([
    ['a file', 'mv .git/refs/heads/Main .git/moved-Main', (w, tag) => writeFileSync(headsDir(w, 'Main'), `${tag}\n`)],
    ['packed', 'take its line out of .git/packed-refs', (w, tag) => writePacked(w, [w.c1, 'refs/heads/main'], [tag, 'refs/heads/Main'])],
  ])('Main, %s, names a tag: refused with the commit behind it and the step that keeps it', (name, step, plant) => {
    const w = world();
    const hand = sideCommit(w);
    git(w.repo, 'tag', '-a', '-m', 'a tag', 'v1', hand);
    git(w.repo, 'pack-refs', '--all');
    const tag = git(w.repo, 'rev-parse', 'refs/tags/v1');
    plant(w, tag);
    const why = whyOf(run(w));
    expect(why).toContain(`refs/heads/Main names ${tag}, a tag on the commit ${hand}; keep that with git branch kept-main ${hand}, then `);
    expect(why).toContain(step);
    expect(why).toMatch(/main is unchanged$/);
    follow(w, why, `git branch kept-main ${hand}`);
    if (name === 'a file') follow(w, why, step);
    else writePacked(w, [w.c1, 'refs/heads/main']);
    expect(run(w)).toEqual({ ok: true });
    expect(branchAt(w, 'kept-main')).toBe(hand);
    atHead(w);
  });

  test.each<[string, Buffer]>([
    ['holds something else', zobject('commit', 'junk')],
    ['cannot be unpacked', Buffer.from('not packed at all')],
  ])('Main names a commit whose object %s: the words for a missing commit, and a second run after the step ends right', (_name, bytes) => {
    const w = world(true);
    const hand = sideCommit(w);
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(headsDir(w, 'Main'), `${hand}\n`);
    forge(w.repo, hand, bytes);
    const was = snapshot(w);
    const why = whyOf(run(w));
    expect(why).toContain(`${noCommit('refs/heads/Main', hand)}move it aside with mv`);
    expect(why).toMatch(/main is unchanged$/);
    expect(snapshot(w)).toEqual(was);
    follow(w, why, 'mv .git/refs/heads/Main .git/moved-Main');
    expect(run(w)).toEqual({ ok: true });
    atHead(w);
  });

  test('HEAD on a Main that names no commit here: the step sets HEAD back as well, and a second run ends right', () => {
    const w = world();
    git(w.repo, 'pack-refs', '--all');
    writeFileSync(headsDir(w, 'Main'), `${'d'.repeat(40)}\n`);
    writeFileSync(at(w, 'HEAD'), 'ref: refs/heads/Main\n');
    const was = snapshot(w);
    const why = whyOf(run(w));
    expect(why).toMatch(/main is unchanged$/);
    expect(snapshot(w)).toEqual(was);
    follow(w, why, 'mv .git/refs/heads/Main .git/moved-Main', 'git symbolic-ref HEAD refs/heads/main');
    expect(run(w)).toEqual({ ok: true });
    atHead(w);
  });

  // The file is written as git writes it while it is still called Main, and then renamed. So what a run cut short
  // between the two leaves is this, with HEAD on main; there is never a main that is not as git writes it.
  test('a run cut short just before Main became main: a second run ends right', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    unlinkSync(headsDir(w, 'main'));
    writeFileSync(headsDir(w, 'Main'), hand);
    writeFileSync(headsDir(w, 'Main.lock'), '');
    const why = whyOf(run(w));
    expect(why).toContain(locked('refs/heads/Main'));
    expect(readdirSync(headsDir(w)).sort()).toEqual(['Main', 'Main.lock', 'stray']);
    expect(readFileSync(headsDir(w, 'Main'), 'utf8')).toBe(hand);
    unlinkSync(headsDir(w, 'Main.lock'));
    writeFileSync(headsDir(w, 'Main'), `${hand}\n`);
    expect(restore(w.p, { now: () => NOW + 1 })).toMatchObject({ ok: true });
    expect(strays(w)).toEqual(strayLines(hand));
    atHead(w);
  });

  test('HEAD goes back to main before the move: a run stopped by the move finds it there, and a second run ends right', () => {
    const w = world();
    const hand = handOnMain(w);
    // A folder where the file is to go, so that it cannot be moved there.
    mkdirSync(aside(w, 'second-Main'), { recursive: true });
    const why = whyOf(run(w));
    expect(why).toMatch(/main is unchanged; HEAD was set back to main$/);
    expect(readFileSync(at(w, 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n');
    expect(readFileSync(headsDir(w, 'Main'), 'utf8')).toBe(`${hand}\n`);
    expect(restore(w.p, { now: () => NOW + 1 })).toEqual({ ok: true, told: [movedAside(hand)] });
    atHead(w);
  });

  test.each([
    ['made by this run goes again', false],
    ['that was there before stays', true],
  ])("a failed read-tree, main at one hand commit and the checkout at another: main is put back, and its stray branch %s", (_name, before) => {
    const w = world();
    const one = commit(w.repo, 'b.txt', 'one by hand');
    if (before) git(w.repo, 'branch', strayOf(one), one);
    git(w.repo, 'pack-refs', '--all');
    git(w.repo, 'checkout', '-q', '-b', 'Main');
    const two = commit(w.repo, 'b.txt', 'two by hand');
    chmodSync(w.repo, 0o555);
    let why: string;
    try {
      why = whyOf(run(w));
    } finally {
      chmodSync(w.repo, 0o755);
    }
    expect(why).toContain(`main is unchanged; HEAD was set back to main; the branch Main was moved aside, its commit is on ${strayOf(two)}`);
    expect(why).not.toContain('some files may');
    expect(mainText(w.repo)).toBe(one);
    expect(strays(w)).toEqual(before ? strayLines(one, two) : strayLines(two));
    expect(run(w)).toEqual({ ok: true, stray: strayOf(one) });
    expect(strays(w)).toEqual(strayLines(one, two));
    atHead(w);
  });

  test('a read-tree that fails halfway: the refusal names the step for the files, which keeps an edit made since, and a second run after it ends right', () => {
    const w = world();
    git(w.repo, 'pack-refs', '--all');
    git(w.repo, 'checkout', '-q', '-b', 'Main');
    commit(w.repo, 'b.txt', 'hand b');
    const hand = commit(w.repo, 'a.txt', 'hand a');
    const fixed = join(w.repo, 'b.txt');
    // git writes a.txt first; b.txt it may not replace.
    execFileSync('/usr/bin/chflags', ['uchg', fixed]);
    let why: string;
    try {
      why = whyOf(run(w));
    } finally {
      execFileSync('/usr/bin/chflags', ['nouchg', fixed]);
    }
    expect(filesOf(w.repo)).toEqual(['a.txt: zero', 'b.txt: hand b']);
    expect(why).toContain("; some files may already be the head's: commit them with git commit -a, and run restore again: that commit is then kept on a stray branch");
    expect(why).toContain(`the branch Main was moved aside, its commit is on ${strayOf(hand)}`);
    writeFileSync(join(w.repo, 'a.txt'), 'edited since');
    git(w.repo, 'commit', '-q', '-a', '-m', 'as the step says');
    const since = git(w.repo, 'rev-parse', 'HEAD');
    expect(run(w)).toEqual({ ok: true, stray: strayOf(since) });
    expect(git(w.repo, 'show', `${since}:a.txt`)).toBe('edited since');
    expect(strays(w)).toEqual(strayLines(hand, since));
    atHead(w);
  });

  // git status sees that nothing in the file has changed; read-tree goes by the times in the index alone.
  test('a file whose time is not the one in the index, with nothing changed in it: restored', () => {
    const w = world();
    const hand = commit(w.repo, 'b.txt', 'hand');
    utimesSync(join(w.repo, 'b.txt'), new Date(1000), new Date(1000));
    expect(run(w)).toEqual({ ok: true, stray: strayOf(hand) });
    atHead(w);
  });

  test('an index.lock left behind is named, and once it is gone a second run ends right', () => {
    const w = world();
    const hand = commit(w.repo, 'b.txt', 'hand');
    utimesSync(join(w.repo, 'b.txt'), new Date(1000), new Date(1000));
    writeFileSync(at(w, 'index.lock'), '');
    expect(whyOf(run(w))).toContain('index.lock');
    expect(mainText(w.repo)).toBe(hand);
    unlinkSync(at(w, 'index.lock'));
    expect(run(w)).toMatchObject({ ok: true });
    atHead(w);
  });

  test('a read-tree that fails after it has written a file only the head has: the steps end it', () => {
    const w = world();
    git(w.repo, 'reset', '-q', '--hard', w.c0);
    const hand = commit(w.repo, 'a.txt', 'hand a');
    const fixed = join(w.repo, 'a.txt');
    const untracked = '; if git names an untracked file, move it out of the checkout and run restore again';
    execFileSync('/usr/bin/chflags', ['uchg', fixed]);
    try {
      expect(whyOf(run(w))).toContain(untracked);
    } finally {
      execFileSync('/usr/bin/chflags', ['nouchg', fixed]);
    }
    expect(filesOf(w.repo)).toEqual(['a.txt: hand a', 'b.txt: one']);
    const why = whyOf(run(w));
    expect(why).toContain("Untracked working tree file 'b.txt'");
    expect(why).toContain(untracked);
    renameSync(join(w.repo, 'b.txt'), join(w.dir, 'b.txt'));
    expect(run(w)).toEqual({ ok: true, stray: strayOf(hand) });
    atHead(w);
  });

  // No row holds two loose second names (Main and MAIN as two files): this disk makes one file of them, and with a
  // made-up listing the renames would act on that one file, which shows nothing of a disk that heeds case. The packed
  // rows above hold two names; the loose ones go through the same loop one after the other. For the same reason no row
  // holds a file `main` that appears beside `Main` just before the rename.
});

// ---- what stands in the checkout afterwards ----

// The signed commit can be whole and the checkout wrong all the same: git may write another copy of an object than the
// one that was checked, or go by what the index says of a file and leave it as it is.
describe('restore checks what stands in the checkout', () => {
  type Files = Record<string, string | Buffer>;
  const put = (files: Files) => (repo: string): void => {
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(repo, name, '..'), { recursive: true });
      writeFileSync(join(repo, name), content);
    }
  };

  /** A signed head made by `newer` on top of a commit made by `older`; main and the checkout stand at the older one. */
  function between(older: (repo: string) => void, newer: (repo: string) => void) {
    const w = world(true);
    older(w.repo);
    const before = commitAll(w.repo, 'before');
    newer(w.repo);
    const head = commitAll(w.repo, 'head');
    land(w, head);
    indexIsNewer(w.repo);
    git(w.repo, 'reset', '-q', '--hard', before);
    return { ...w, before, head };
  }

  /** One of each kind the head can list, and only `write.txt` differs between the two commits. */
  const mixed = () =>
    between(
      (repo) => {
        put({ 'keep.txt': 'same\n', 'write.txt': 'old\n', 'deep/er/x.txt': 'deep\n', 'one/same.txt': 'twice\n', 'two/same.txt': 'twice\n', 'two\nlines.txt': 'odd\n', 'run.sh': 'echo\n' })(repo);
        chmodSync(join(repo, 'run.sh'), 0o755);
        symlinkSync('keep.txt', join(repo, 'link'));
      },
      put({ 'write.txt': 'new\n' }),
    );

  /** Writes what the disk says of a file into its record in the index, so that git takes it for the one it wrote. */
  function vouch(repo: string, path: string): void {
    const file = join(repo, path);
    // git reads a file again when it is not older than the index.
    lutimesSync(file, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
    const s = lstatSync(file, { bigint: true });
    const index = join(repo, '.git', 'index');
    const bytes = readFileSync(index);
    // A record is 62 bytes, then the name.
    const at = bytes.indexOf(`${path}\0`) - 62;
    const SECOND = 1_000_000_000n;
    const fields: [number, bigint][] = [
      [0, s.ctimeNs / SECOND],
      [4, s.ctimeNs % SECOND],
      [8, s.mtimeNs / SECOND],
      [12, s.mtimeNs % SECOND],
      [16, s.dev],
      [20, s.ino],
      [28, s.uid],
      [32, s.gid],
      [36, s.size],
    ];
    for (const [offset, value] of fields) bytes.writeUInt32BE(Number(value & 0xffffffffn), at + offset);
    createHash('sha1').update(bytes.subarray(0, -20)).digest().copy(bytes, bytes.length - 20);
    writeFileSync(index, bytes);
  }

  /** As when seconds lie between a file and the index: git reads a file again when both are of the same second. */
  function indexIsNewer(repo: string): void {
    const later = new Date(Date.now() + 5_000);
    utimesSync(join(repo, '.git', 'index'), later, later);
  }

  /**
   * Puts another copy of an object of the head into a pack that git asks after the one with the true copy, and with
   * `other` one of that file as well. What it returns takes that pack away again.
   */
  function addForgedCopy(w: World & { head: string }, path: string, content: string, other?: string): () => void {
    const idOf = (s: string): string => git(w.repo, 'rev-parse', `${w.head}${s}`);
    const top = idOf('^{tree}');
    const ids = [path, ...(other === undefined ? [] : [other])].map((p) => idOf(`:${p}`));
    const packs = ['sound', 'forged'].map((n) => join(w.dir, n)) as [string, string];
    for (const p of packs) mkdirSync(p);
    gitIn(w.repo, Buffer.from(ids.map((id) => `${id}\n`).join('')), 'pack-objects', '-q', join(packs[0], 'pack'));
    for (const id of ids) forge(w.repo, id, zobject('blob', content));
    // The folder lies beside the forged copy: git looks for the next object where it found the last one.
    gitIn(w.repo, Buffer.from([top, ...ids].map((id) => `${id}\n`).join('')), 'pack-objects', '-q', join(packs[1], 'pack'));
    const folder = readFileSync(loose(w.repo, top));
    for (const one of [top, ...ids]) unlinkSync(loose(w.repo, one));
    const now = Date.now() / 1000;
    const inPack = (f: string): string => join(w.repo, '.git', 'objects', 'pack', f);
    const forged = readdirSync(packs[1]);
    for (const [i, from] of packs.entries()) {
      for (const f of readdirSync(from)) {
        // The newer pack is asked first.
        utimesSync(join(from, f), now - i * 86_400, now - i * 86_400);
        renameSync(join(from, f), inPack(f));
      }
    }
    return () => {
      for (const f of forged) unlinkSync(inPack(f));
      // The folder was in that pack alone.
      writeFileSync(loose(w.repo, top), folder);
    };
  }

  const UNCHANGED = 'main is unchanged';
  /** A refusal once main is at the head: moved there in this run, away from the commit `before`, or not. */
  const refused = (what: string, main: string | { before: string }) => {
    const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const [stray, said] = typeof main === 'string' ? ['', main] : [`; the stray commits are on stray/${day}-${main.before.slice(0, 7)}`, 'main was moved to the head'];
    return { ok: false, why: `main is at the head, but ${what}${stray}; the .git folder was cleaned and ${said}` };
  };
  const unsigned = (path: string): string =>
    `${path} in the checkout is not what was signed; move that file out of the checkout, bring it back with git --attr-source=refs/heads/main checkout main -- and its path, and run restore again`;
  const notSigned = (path: string, main: string | { before: string }) => refused(unsigned(path), main);

  const T = Date.now();
  const runAt = (w: World, time = T, p: Pins = w.p) => restore(p, { now: () => time });
  /** Where a run puts what it found in the place of a signed file. */
  const asideAt = (w: World, time = T): string => join(w.repo, '.git', `guard-restored-${time}`, 'checkout');
  const movedOut = (names: string, time = T): string =>
    `${names} ${names.includes(', ') ? 'were not what was signed; they were' : 'was not what was signed; it was'} moved into .git/guard-restored-${time}/checkout`;
  /** A refusal that also tells of what was moved out. */
  const andTold = (r: { ok: boolean; why: string }, line: string) => ({ ...r, why: `${r.why}; ${line}` });
  /** The answer when all is right in the end; `before` is there when main came from that commit. */
  const healed = (line: string, before?: string) => ({
    ok: true,
    ...(before === undefined ? {} : { stray: `stray/${new Date(T).toISOString().slice(0, 10).replaceAll('-', '')}-${before.slice(0, 7)}` }),
    told: [line],
  });
  const stands = (file: string): string => (lstatSync(file).isSymbolicLink() ? `to ${readlinkSync(file)}` : readFileSync(file, 'latin1'));

  /** The step a refusal names, word for word. */
  function bringBack(w: World, ...paths: string[]): void {
    paths.forEach((path, i) => renameSync(join(w.repo, path), join(w.dir, `moved-out-${i}`)));
    git(w.repo, '--attr-source=refs/heads/main', 'checkout', 'main', '--', ...paths);
  }

  test.each([
    ['at an older commit', false],
    ['at the head already', true],
  ])('nothing tampered with, main %s: restored', (_name, atHead) => {
    const w = mixed();
    if (atHead) git(w.repo, 'reset', '-q', '--hard', w.head);
    expect(restore(w.p)).toMatchObject({ ok: true });
    expect(readFileSync(join(w.repo, 'write.txt'), 'utf8')).toBe('new\n');
    expect(readdirSync(w.inbox)).toHaveLength(1);
  });

  test('an object with a second copy in another pack, and git writes the forged one each time: refused by name, again on a second run, until that pack is gone and the step is followed', () => {
    const w = mixed();
    const takeAway = addForgedCopy(w, 'write.txt', 'bad\n');
    expect(runAt(w)).toEqual(andTold(notSigned('write.txt', w), movedOut('write.txt')));
    expect(readFileSync(join(w.repo, 'write.txt'), 'utf8')).toBe('bad\n');
    expect(readFileSync(join(asideAt(w), 'write.txt'), 'utf8')).toBe('bad\n');
    expect(readdirSync(w.inbox)).toEqual([]);
    indexIsNewer(w.repo);
    expect(runAt(w, T + 1)).toEqual(andTold(notSigned('write.txt', UNCHANGED), movedOut('write.txt', T + 1)));
    takeAway();
    bringBack(w, 'write.txt');
    expect(runAt(w, T + 2)).toEqual({ ok: true });
    expect(readFileSync(join(w.repo, 'write.txt'), 'utf8')).toBe('new\n');
  });

  test('two files of which git has forged copies: both are named, and once the pack is gone the step for more than one ends right', () => {
    const w = between(put({ 'one.txt': 'old 1\n', 'two.txt': 'old 2\n' }), put({ 'one.txt': 'new 1\n', 'two.txt': 'new 2\n' }));
    const takeAway = addForgedCopy(w, 'one.txt', 'bad\n', 'two.txt');
    const r = runAt(w);
    expect(r).toEqual(
      andTold(
        refused('one.txt, two.txt in the checkout are not what was signed; move those files out of the checkout, bring them back with git --attr-source=refs/heads/main checkout main -- and their paths, and run restore again', w),
        movedOut('one.txt, two.txt'),
      ),
    );
    takeAway();
    // The refusal is what there is to go by.
    bringBack(w, .../^main is at the head, but (.*) in the checkout are /.exec((r as { why: string }).why)![1]!.split(', '));
    expect(runAt(w, T + 1)).toEqual({ ok: true });
    expect(['one.txt', 'two.txt'].map((f) => stands(join(w.repo, f)))).toEqual(['new 1\n', 'new 2\n']);
  });

  test('a link where the folder for the files is to be: the file stays in the checkout and is refused, and nothing is moved behind the link', () => {
    const w = mixed();
    writeFileSync(join(w.repo, 'keep.txt'), 'evil\n');
    vouch(w.repo, 'keep.txt');
    mkdirSync(join(w.dir, 'elsewhere'));
    mkdirSync(join(asideAt(w), '..'));
    symlinkSync(join(w.dir, 'elsewhere'), asideAt(w));
    const link = `; .git/guard-restored-${T}/checkout is a link: stop the sessions that work in this project, see what lies behind it, and run restore again`;
    expect(runAt(w)).toEqual(refused(unsigned('keep.txt') + link, w));
    expect(stands(join(w.repo, 'keep.txt'))).toBe('evil\n');
    expect(readdirSync(join(w.dir, 'elsewhere'))).toEqual([]);
  });

  test('an index.lock left behind: the refusal ends with what git said of it, and once it is gone the step ends right', () => {
    const w = mixed();
    git(w.repo, 'reset', '-q', '--hard', w.head);
    writeFileSync(join(w.repo, 'keep.txt'), 'evil\n');
    vouch(w.repo, 'keep.txt');
    writeFileSync(join(w.repo, '.git', 'index.lock'), '');
    const said = `; git said: fatal: Unable to create '${join(w.repo, '.git', 'index.lock')}': File exists.`;
    expect(runAt(w)).toEqual(andTold(refused(unsigned('keep.txt') + said, UNCHANGED), movedOut('keep.txt')));
    expect(readdirSync(w.inbox)).toEqual([]);
    unlinkSync(join(w.repo, '.git', 'index.lock'));
    // Nothing stands there any more that could be moved out.
    expect(existsSync(join(w.repo, 'keep.txt'))).toBe(false);
    git(w.repo, '--attr-source=refs/heads/main', 'checkout', 'main', '--', 'keep.txt');
    expect(runAt(w, T + 1)).toEqual({ ok: true });
    expect(stands(join(w.repo, 'keep.txt'))).toBe('same\n');
  });

  test('two wrong files, and git has a forged copy of one: the other is right afterwards, and both are told', () => {
    const w = mixed();
    writeFileSync(join(w.repo, 'keep.txt'), 'evil\n');
    vouch(w.repo, 'keep.txt');
    addForgedCopy(w, 'write.txt', 'bad\n');
    expect(runAt(w)).toEqual(andTold(notSigned('write.txt', w), movedOut('keep.txt, write.txt')));
    expect(readFileSync(join(w.repo, 'keep.txt'), 'utf8')).toBe('same\n');
    expect(readFileSync(join(asideAt(w), 'keep.txt'), 'utf8')).toBe('evil\n');
  });

  const behindIndex: [string, string, string, (file: string) => void][] = [
    ['a file', 'keep.txt', 'keep.txt', (file) => writeFileSync(file, 'evil\n')],
    ['a file in the second of two folders that are the same', 'two/same.txt', 'two/same.txt', (file) => writeFileSync(file, 'evil!\n')],
    ['a file whose name holds a newline', 'two\nlines.txt', '"two\\nlines.txt"', (file) => writeFileSync(file, 'bad\n')],
    ['a file with CRLF for its LF, which no attribute asks for', 'keep.txt', 'keep.txt', (file) => writeFileSync(file, 'same\r\n')],
    [
      'a link that points elsewhere',
      'link',
      'link',
      (file) => {
        unlinkSync(file);
        symlinkSync('evil.txt', file);
      },
    ],
  ];
  test.each(behindIndex.flatMap(([name, ...rest]) => [false, true].map((atHead) => [name, atHead ? 'at the head already' : 'at an older commit', atHead, ...rest] as const)))(
    '%s, changed behind the index, main %s: put right, what stood there moved out and told, and a second run finds nothing to do',
    (_name, _where, atHead, path, shown, change) => {
      const w = mixed();
      if (atHead) git(w.repo, 'reset', '-q', '--hard', w.head);
      const file = join(w.repo, path);
      const signed = stands(file);
      change(file);
      const was = stands(file);
      vouch(w.repo, path);
      expect(git(w.repo, 'status', '--porcelain')).toBe('');
      expect(runAt(w)).toEqual(healed(movedOut(shown), atHead ? undefined : w.before));
      expect(stands(file)).toBe(signed);
      expect(stands(join(asideAt(w), path))).toBe(was);
      expect(readdirSync(w.inbox)).toEqual([`restore-${T}.notice`]);
      expect(runAt(w, T + 1)).toEqual({ ok: true });
      expect(existsSync(asideAt(w, T + 1))).toBe(false);
    },
  );

  test('a refusal after main has moved says where the hand commit is', () => {
    const w = mixed();
    addForgedCopy(w, 'write.txt', 'bad\n');
    expect((restore(w.p) as { why: string }).why).toMatch(/stray\/\d{8}-[0-9a-f]{7}/);
  });

  test('a notice that cannot be written: the refusal says where the hand commit is', () => {
    const w = mixed();
    rmdirSync(w.inbox);
    expect((restore(w.p) as { why: string }).why).toMatch(new RegExp(`^restored, but the notice could not be written: .*; the stray commits are on stray/\\d{8}-${w.before.slice(0, 7)}$`));
    expect(git(w.repo, 'rev-parse', 'refs/heads/main')).toBe(w.head);
  });

  test('a file over 128 MB: named as not checked, left where it is, and no notice is left', () => {
    const w = mixed();
    // No room is taken on the disk for what was never written.
    truncateSync(join(w.repo, 'keep.txt'), 128 * 1024 * 1024 + 1);
    vouch(w.repo, 'keep.txt');
    expect(runAt(w)).toEqual(refused('keep.txt was not checked: it is over 128 MB', w));
    expect(statSync(join(w.repo, 'keep.txt')).size).toBe(128 * 1024 * 1024 + 1);
    expect(existsSync(asideAt(w))).toBe(false);
    expect(readdirSync(w.inbox)).toEqual([]);
  });

  // git looks at the bit itself, whatever the index says, unless the config tells it not to.
  test('an executable bit taken away where the pinned config has git pass over it: put right', () => {
    const w = mixed();
    chmodSync(join(w.repo, 'run.sh'), 0o644);
    const p = { ...w.p, configBaseline: [...BASELINE, 'core\tfilemode = false'] } as Pins;
    expect(runAt(w, T, p)).toEqual(healed(movedOut('run.sh'), w.before));
    expect(statSync(join(w.repo, 'run.sh')).mode & 0o100).toBe(0o100);
    expect(statSync(join(asideAt(w), 'run.sh')).mode & 0o777).toBe(0o644);
    expect(runAt(w, T + 1, p)).toEqual({ ok: true });
  });

  test.each<[string, (w: World) => void]>([
    ['an executable bit taken away', (w) => chmodSync(join(w.repo, 'run.sh'), 0o644)],
    [
      'a folder moved away, with a link to it in its place',
      (w) => {
        renameSync(join(w.repo, 'deep'), join(w.dir, 'elsewhere'));
        symlinkSync(join(w.dir, 'elsewhere'), join(w.repo, 'deep'));
      },
    ],
  ])('%s: git sees it, so the checkout is dirty and nothing moves', (_name, change) => {
    const w = mixed();
    change(w);
    const r = restore(w.p);
    expect(r.ok).toBe(false);
    expect((r as { why: string }).why).toMatch(/^the checkout is dirty; .*main is unchanged$/);
    expect(git(w.repo, 'rev-parse', 'refs/heads/main')).toBe(w.before);
  });

  test('an ignored link where the head has a folder: the folder is made, and nothing is written behind the link', () => {
    const w = between(put({ '.gitignore': 'sub\n' }), put({ '.gitignore': '', 'sub/x.txt': 'x\n' }));
    mkdirSync(join(w.dir, 'elsewhere'));
    symlinkSync(join(w.dir, 'elsewhere'), join(w.repo, 'sub'));
    expect(restore(w.p)).toMatchObject({ ok: true });
    expect(readdirSync(join(w.dir, 'elsewhere'))).toEqual([]);
    expect(lstatSync(join(w.repo, 'sub')).isDirectory()).toBe(true);
    expect(readFileSync(join(w.repo, 'sub', 'x.txt'), 'utf8')).toBe('x\n');
  });

  // ---- a forged object of the head: found before anything is written ----

  const SIGNED = 'echo signed\n';
  const N = SIGNED.length;
  const zipped = (raw: string): Buffer => deflateSync(Buffer.from(raw));

  test.each<[string, (id: string) => string]>([
    ['says it is empty and has a true record behind other text', (id) => `blob 0\0echo evil\nexit 0\n${id} blob ${N}\n${SIGNED}`],
    ['says its true size and has text behind it', () => `blob ${N}\0${SIGNED}echo evil\n`],
  ])('a file object that %s: refused, and nothing moves', (_name, raw) => {
    const w = between(put({ 'write.txt': 'old\n' }), put({ 'write.txt': SIGNED }));
    const id = git(w.repo, 'rev-parse', `${w.head}:write.txt`);
    forge(w.repo, id, zipped(raw(id)));
    const was = stateOf(w.repo);
    expect(restore(w.p)).toEqual({ ok: false, why: `the head does not match its hash at write.txt; the .git folder was cleaned and ${UNCHANGED}` });
    expect(stateOf(w.repo)).toEqual(was);
    expect(readdirSync(w.inbox)).toEqual([]);
  });

  test.each<[string, string, string, string]>([
    ['a file', ':write.txt', 'blob', 'write.txt'],
    ['the top folder', '^{tree}', 'tree', 'the top folder'],
  ])('%s whose header says it is over 128 MB: refused as too large, on the word of git, and nothing moves', (_name, spec, type, place) => {
    const w = between(put({ 'write.txt': 'old\n' }), put({ 'write.txt': SIGNED }));
    forge(w.repo, git(w.repo, 'rev-parse', `${w.head}${spec}`), zipped(`${type} ${128 * 1024 * 1024 + 1}\0b`));
    const was = stateOf(w.repo);
    expect(restore(w.p)).toEqual({ ok: false, why: `git says that ${place} is over 128 MB, too large to be checked here; nothing in the checkout was moved; if that file is not so large, its object in .git was changed; the .git folder was cleaned and ${UNCHANGED}` });
    expect(stateOf(w.repo)).toEqual(was);
    expect(readdirSync(w.inbox)).toEqual([]);
  });

  test('two forged file objects, where a signed file holds the header line of the other: refused, and nothing moves', () => {
    const y = gitIn(world().repo, Buffer.from(SIGNED), 'hash-object', '--stdin');
    const line = `${y} blob ${N}\n`;
    const signed = `intro\n${line}rest\n`;
    const w = between(put({ 'f.txt': 'old\n' }), put({ 'f.txt': signed, 'z.txt': SIGNED }));
    forge(w.repo, git(w.repo, 'rev-parse', `${w.head}:f.txt`), zipped(`blob ${signed.length}\0intro`));
    forge(w.repo, y, zipped(`blob ${N}\0rest\n\n${line}${SIGNED}`));
    const was = stateOf(w.repo);
    expect(restore(w.p)).toEqual({ ok: false, why: `the head does not match its hash at f.txt; the .git folder was cleaned and ${UNCHANGED}` });
    expect(stateOf(w.repo)).toEqual(was);
  });

  // ---- attributes: those of the signed head and no others ----

  test('an attributes file planted in the checkout does not change what is written', () => {
    const w = mixed();
    writeFileSync(join(w.repo, '.gitattributes'), 'write.txt text eol=crlf\n');
    expect(restore(w.p)).toMatchObject({ ok: true });
    expect(readFileSync(join(w.repo, 'write.txt'), 'utf8')).toBe('new\n');
  });

  test.each([
    ['of the same second', 0],
    ['with the index newer', 5],
  ])('a changed file that a planted attributes file hides from git status is found afterwards and put right, file and index then %s', (_name, later) => {
    const w = mixed();
    // An encoding with a byte for each letter: git takes a file of another size for changed without reading it.
    writeFileSync(join(w.repo, '.gitattributes'), 'keep.txt working-tree-encoding=IBM037\n');
    writeFileSync(join(w.repo, 'keep.txt'), Buffer.from([0xa2, 0x81, 0x94, 0x85, 0x25]));
    expect(git(w.repo, 'status', '--porcelain')).toBe('?? .gitattributes');
    expect(runAt(w)).toEqual(healed(movedOut('keep.txt'), w.before));
    expect(readFileSync(join(asideAt(w), 'keep.txt'))).toEqual(Buffer.from([0xa2, 0x81, 0x94, 0x85, 0x25]));
    // The planted file is still there. git reads a file of the index's second again, and by what is planted.
    const second = Math.floor(statSync(join(w.repo, 'keep.txt')).mtimeMs / 1000) + later;
    utimesSync(join(w.repo, '.git', 'index'), second, second);
    expect(restore(w.p)).toEqual({ ok: true });
    expect(readFileSync(join(w.repo, 'keep.txt'), 'utf8')).toBe('same\n');
  });

  test('a planted attributes file does not speak for a file when the head has attributes of its own', () => {
    const w = between(put({ '.gitattributes': '*.md text\n', 'sub/x.txt': 'a\n', 'write.txt': 'old\n' }), put({ 'write.txt': 'new\n' }));
    put({ 'sub/.gitattributes': '*.txt text eol=crlf\n', 'sub/x.txt': 'a\r\n' })(w.repo);
    vouch(w.repo, 'sub/x.txt');
    expect(runAt(w)).toEqual(healed(movedOut('sub/x.txt'), w.before));
    expect(readFileSync(join(w.repo, 'sub', 'x.txt'), 'utf8')).toBe('a\n');
  });

  test('a forged second copy of the signed attributes file lets no CRLF pass', () => {
    const w = between(put({ '.gitattributes': '*.md text\n', 'write.txt': 'old\n' }), put({ 'write.txt': 'new\n' }));
    addForgedCopy(w, '.gitattributes', '*.txt text eol=crlf\n');
    expect({ ok: restore(w.p).ok, text: readFileSync(join(w.repo, 'write.txt'), 'utf8') }).not.toEqual({ ok: true, text: 'new\r\n' });
  });

  test('a forged second copy of the signed attributes file cannot hide a filter', () => {
    const w = between(put({ '.gitattributes': '*.big filter=lfs\n', 'x.big': 'old\n' }), put({ 'x.big': 'new\n' }));
    addForgedCopy(w, '.gitattributes', '*.md text\n');
    expect(restore(w.p)).toEqual(refused('x.big was not checked: its attributes name a filter, and restore runs none', w));
  });

  test('files with CRLF that are the same in both commits, when the head no longer asks for it: both put right, and told in one line', () => {
    const w = between(put({ '.gitattributes': '*.txt text eol=crlf\n', 't.txt': 'same\n', 'u.txt': 'too\n' }), (repo) => unlinkSync(join(repo, '.gitattributes')));
    for (const f of ['t.txt', 'u.txt']) unlinkSync(join(w.repo, f));
    git(w.repo, 'checkout', '--', 't.txt', 'u.txt');
    indexIsNewer(w.repo);
    expect(readFileSync(join(w.repo, 't.txt'), 'utf8')).toBe('same\r\n');
    expect(runAt(w)).toEqual(healed(movedOut('t.txt, u.txt'), w.before));
    expect(['t.txt', 'u.txt'].map((f) => stands(join(w.repo, f)))).toEqual(['same\n', 'too\n']);
    expect(['t.txt', 'u.txt'].map((f) => stands(join(asideAt(w), f)))).toEqual(['same\r\n', 'too\r\n']);
    expect(runAt(w, T + 1)).toEqual({ ok: true });
  });

  // The files stand as git wrote them by the pinned config, which nobody has signed; and so git writes those that differ
  // between the two commits. All are then put right.
  test.each<[string, string, string[], Files]>([
    ['core.autocrlf', 'true', ['keep.txt', 'write.txt'], {}],
    ['core.eol', 'crlf', ['.gitattributes', 'keep.txt', 'write.txt'], { '.gitattributes': '* text=auto\n' }],
  ])('a pinned %s = %s: every file ends with the signed bytes, and a second run finds nothing to do', (key, value, names, more) => {
    const w = between(put({ 'keep.txt': 'same\n', 'write.txt': 'old\n', ...more }), put({ 'write.txt': 'new\n' }));
    git(w.repo, 'config', key, value);
    for (const n of names) unlinkSync(join(w.repo, n));
    git(w.repo, 'checkout', '--', '.');
    indexIsNewer(w.repo);
    expect(stands(join(w.repo, 'keep.txt'))).toBe('same\r\n');
    expect(git(w.repo, 'status', '--porcelain')).toBe('');
    const p = { ...w.p, configBaseline: [...BASELINE, key.replace('.', '\t') + ` = ${value}`] } as Pins;
    expect(runAt(w, T, p)).toEqual(healed(movedOut(names.join(', ')), w.before));
    const signed: Files = { 'keep.txt': 'same\n', 'write.txt': 'new\n', ...more };
    expect(Object.fromEntries(names.map((n) => [n, stands(join(w.repo, n))]))).toEqual(signed);
    expect(runAt(w, T + 1, p)).toEqual({ ok: true });
  });

  // git reads such files again, and must do it by the config they were written with.
  test.each<[string, (repo: string, files: string[]) => void]>([
    [
      'in the same second as the checkout',
      (repo, files) => {
        const second = Math.floor(statSync(files[0]!).mtimeMs / 1000);
        utimesSync(join(repo, '.git', 'index'), second, second);
      },
    ],
    [
      'with files of a time in the future',
      (_repo, files) => {
        const later = new Date(Date.now() + 86_400_000);
        for (const f of files) utimesSync(f, later, later);
      },
    ],
    [
      'with files of another time, beside a planted attributes file',
      (repo, files) => {
        for (const f of files) utimesSync(f, new Date(1000), new Date(1000));
        writeFileSync(join(repo, '.gitattributes'), '* -text\n');
      },
    ],
  ])('a pinned core.autocrlf = true, %s: every file ends with the signed bytes', (_name, change) => {
    const w = between(put({ 'keep.txt': 'same\n', 'write.txt': 'old\n' }), put({ 'write.txt': 'new\n' }));
    git(w.repo, 'config', 'core.autocrlf', 'true');
    const files = ['a.txt', 'b.txt', 'keep.txt', 'write.txt'].map((n) => join(w.repo, n));
    for (const f of files) unlinkSync(f);
    git(w.repo, 'checkout', '--', '.');
    expect(stands(files[3]!)).toBe('old\r\n');
    change(w.repo, files);
    const p = { ...w.p, configBaseline: [...BASELINE, 'core\tautocrlf = true'] } as Pins;
    expect(runAt(w, T, p)).toEqual(healed(movedOut('keep.txt, write.txt'), w.before));
    expect(files.slice(2).map(stands)).toEqual(['same\n', 'new\n']);
  });

  /**
   * A tag main with attributes of its own, a planted attributes file, and a file it hides. Where git is given a commit
   * by a short name, it takes a tag before a branch.
   */
  function besideTag() {
    const w = mixed();
    git(w.repo, 'checkout', '-q', '--detach');
    put({ '.gitattributes': 'keep.txt text eol=crlf\n', 'keep.txt': 'of the tag\n' })(w.repo);
    git(w.repo, 'add', '.gitattributes', 'keep.txt');
    git(w.repo, 'commit', '-q', '-m', 'for the tag');
    git(w.repo, 'tag', 'main');
    git(w.repo, 'checkout', '-q', 'main');
    expect(git(w.repo, 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');
    writeFileSync(join(w.repo, '.gitattributes'), 'keep.txt working-tree-encoding=IBM037\n');
    writeFileSync(join(w.repo, 'keep.txt'), Buffer.from([0xa2, 0x81, 0x94, 0x85, 0x25]));
    return w;
  }

  test('a tag main with attributes of its own, beside a planted attributes file: the file is put right by those of the head', () => {
    const w = besideTag();
    expect(runAt(w)).toEqual(healed(movedOut('keep.txt'), w.before));
    expect(readFileSync(join(w.repo, 'keep.txt'), 'utf8')).toBe('same\n');
    expect(runAt(w, T + 1)).toEqual({ ok: true });
  });

  test('something of that name is in the way where the file would be moved: nothing is written over, the file stays and is refused, and the step ends right beside a tag main', () => {
    const w = besideTag();
    mkdirSync(asideAt(w), { recursive: true });
    writeFileSync(join(asideAt(w), 'keep.txt'), 'of another run');
    const was = stands(join(w.repo, 'keep.txt'));
    expect(runAt(w)).toEqual(notSigned('keep.txt', w));
    expect(stands(join(w.repo, 'keep.txt'))).toBe(was);
    expect(stands(join(asideAt(w), 'keep.txt'))).toBe('of another run');
    expect(readdirSync(w.inbox)).toEqual([]);
    bringBack(w, 'keep.txt');
    expect(readFileSync(join(w.repo, 'keep.txt'), 'utf8')).toBe('same\n');
    expect(runAt(w, T + 1)).toEqual({ ok: true });
  });

  const infoAttributes = (w: World, text: string): void => writeFileSync(join(w.repo, '.git', 'info', 'attributes'), text);
  const TOLD = '; the rules in .git/info/attributes were moved aside';

  test('a rule in .git/info/attributes does not change what is written, and that it was there is told', () => {
    const w = mixed();
    infoAttributes(w, '# mine\n\n  write.txt text eol=crlf\n');
    expect(restore(w.p)).toMatchObject({ ok: true, told: ['the rules in .git/info/attributes were moved aside'] });
    expect(readFileSync(join(w.repo, 'write.txt'), 'utf8')).toBe('new\n');
    expect(restore(w.p)).toEqual({ ok: true });
  });

  test('a rule in .git/info/attributes is told in a refusal too', () => {
    const w = mixed();
    infoAttributes(w, '*.txt -text');
    writeFileSync(join(w.repo, 'keep.txt'), 'edited\n');
    expect((restore(w.p) as { why: string }).why).toMatch(new RegExp(`^the checkout is dirty; .*main is unchanged${TOLD}$`));
  });

  test('rules in a .git/info that is a link are told as well', () => {
    const w = mixed();
    infoAttributes(w, '*.txt -text\n');
    renameSync(join(w.repo, '.git', 'info'), join(w.dir, 'info-real'));
    symlinkSync(join(w.dir, 'info-real'), join(w.repo, '.git', 'info'));
    expect(restore(w.p)).toMatchObject({ ok: true, told: ['the rules in .git/info/attributes were moved aside'] });
  });

  test.each([
    ['that is empty', ''],
    ['with comments and empty lines only', '# a comment\n\n \t\n  # and one more\r\n'],
    ['with a comment that has a carriage return in it', '# a comment\r*.txt text\n'],
    // Looked at from each of its characters anew, such a line would hold restore up for minutes.
    ['with one line of 200 KB of carriage returns', '\r'.repeat(200_000)],
  ])('a .git/info/attributes %s holds no rule, and nothing is told', (_name, text) => {
    const w = world();
    infoAttributes(w, text);
    expect(restore(w.p)).toEqual({ ok: true });
  });

  test('a head whose own attributes name a filter: named as not checked, with the number of the others, and no notice is left', () => {
    const w = between(put({ 'a.txt': 'old\n' }), put({ '.gitattributes': '*.bin filter=lfs -text\n', 'one.bin': 'pointer 1\n', 'two.bin': 'pointer 2\n' }));
    expect(restore(w.p)).toEqual(refused('one.bin was not checked: its attributes name a filter, and restore runs none; and 1 more', w));
    expect(readFileSync(join(w.repo, 'one.bin'), 'utf8')).toBe('pointer 1\n');
    expect(readdirSync(w.inbox)).toEqual([]);
  });

  test('a head whose own attributes ask for CRLF is restored, with the files written so, and a second run says the same', () => {
    const w = between(put({ 't.txt': 'old\n' }), put({ '.gitattributes': '*.txt text eol=crlf\n', 't.txt': 'new\nline\n' }));
    expect(restore(w.p)).toMatchObject({ ok: true });
    expect(readFileSync(join(w.repo, 't.txt'), 'utf8')).toBe('new\r\nline\r\n');
    expect(restore(w.p)).toEqual({ ok: true });
  });

  test('a signed file with both line endings, under attributes that ask for CRLF: restored', () => {
    const w = between(put({ 'a.txt': 'old\n' }), (repo) => {
      // git stores a file under such a rule with LF alone, so this one is added before the rule is there.
      put({ 'm.txt': 'a\r\nb\n' })(repo);
      git(repo, 'add', 'm.txt');
      git(repo, 'update-index', '--assume-unchanged', 'm.txt');
      put({ '.gitattributes': 'm.txt text eol=crlf\n' })(repo);
    });
    expect(gitIn(w.repo, Buffer.alloc(0), 'cat-file', 'blob', `${w.head}:m.txt`)).toBe('a\r\nb');
    expect(restore(w.p)).toMatchObject({ ok: true });
    expect(readFileSync(join(w.repo, 'm.txt'), 'utf8')).toBe('a\r\nb\r\n');
  });

  // The files stand as the attributes of their own commit had git write them, and nobody has changed one since.
  test('a clean checkout of a commit whose attributes ask for CRLF, and a head without them: restored', () => {
    const w = between(put({ '.gitattributes': '*.txt text eol=crlf\n', 't.txt': 'old\n' }), (repo) => {
      unlinkSync(join(repo, '.gitattributes'));
      writeFileSync(join(repo, 't.txt'), 'new\n');
    });
    expect(readFileSync(join(w.repo, 't.txt'), 'utf8')).toBe('old\r\n');
    indexIsNewer(w.repo);
    expect(restore(w.p)).toMatchObject({ ok: true });
    expect(readFileSync(join(w.repo, 't.txt'), 'utf8')).toBe('new\n');
  });

  test('a head whose own attributes ask for another encoding is refused, by the name of the file', () => {
    const w = between(put({ 'enc.txt': 'old\n' }), put({ '.gitattributes': 'enc.txt working-tree-encoding=UTF-16LE\n', 'enc.txt': Buffer.from('new\n', 'utf16le') }));
    expect(git(w.repo, 'show', `${w.head}:enc.txt`)).toBe('new');
    indexIsNewer(w.repo);
    expect(runAt(w)).toEqual(refused('enc.txt was not checked: its attributes ask for another encoding, and restore does not work out what git makes of it; look at it yourself', w));
    expect(readdirSync(w.inbox)).toEqual([]);
  });

  test('a head whose own attributes have git write the hash of a file into it is refused, by the name of the file', () => {
    const w = between(put({ 'id.txt': 'old\n' }), put({ '.gitattributes': 'id.txt ident\n', 'id.txt': '$Id$\n' }));
    expect(runAt(w)).toEqual(refused('id.txt was not checked: its attributes ask for ident, and restore does not work out what git makes of it; look at it yourself', w));
  });

  // git is made to believe the index, so that the run comes as far as the look at the files.
  test.each<[string, string, Buffer, Buffer, string]>([
    ['ident', 'ident', Buffer.from('$Id$\n'), Buffer.from('$Id$\nmine\n'), 'ident'],
    ['working-tree-encoding', 'working-tree-encoding=UTF-16LE', Buffer.from('new\n'), Buffer.from('mine\n', 'utf16le'), 'another encoding'],
  ])('a file under %s that somebody has changed: refused with the line that says to look, and it is not moved', (_name, rule, content, mine, asks) => {
    const w = between(put({ 'x.txt': 'old\n' }), put({ '.gitattributes': `x.txt ${rule}\n`, 'x.txt': rule === 'ident' ? content : Buffer.from(content.toString(), 'utf16le') }));
    git(w.repo, 'reset', '-q', '--hard', w.head);
    writeFileSync(join(w.repo, 'x.txt'), mine);
    vouch(w.repo, 'x.txt');
    indexIsNewer(w.repo);
    expect(runAt(w)).toEqual(refused(`x.txt was not checked: its attributes ask for ${asks}, and restore does not work out what git makes of it; look at it yourself`, UNCHANGED));
    expect(readFileSync(join(w.repo, 'x.txt'))).toEqual(mine);
    expect(existsSync(asideAt(w))).toBe(false);
    expect(readdirSync(w.inbox)).toEqual([]);
  });

  // ---- a file the head has not, which git was to remove ----

  /** The restore of `w` while nothing can be removed from the folder `sub`: git warns of that, and goes on. */
  function withLocked(w: World) {
    chmodSync(join(w.repo, 'sub'), 0o555);
    try {
      return runAt(w);
    } finally {
      chmodSync(join(w.repo, 'sub'), 0o755);
    }
  }

  test.each<[string, string, (repo: string) => void, (repo: string) => void]>([
    ['a file', 'sub/gone.txt', put({ 'sub/gone.txt': 'gone\n', 'sub/stays.txt': 's\n' }), (repo) => unlinkSync(join(repo, 'sub', 'gone.txt'))],
    [
      'a link that leads nowhere',
      'sub/gone',
      (repo) => {
        put({ 'sub/stays.txt': 's\n' })(repo);
        symlinkSync('nowhere', join(repo, 'sub', 'gone'));
      },
      (repo) => unlinkSync(join(repo, 'sub', 'gone')),
    ],
    // git tells a file that has only moved as a rename, not as one that is gone.
    ['a file the head has under another name', 'sub/old.txt', put({ 'sub/old.txt': 'the same words\n', 'sub/stays.txt': 's\n' }), (repo) => renameSync(join(repo, 'sub', 'old.txt'), join(repo, 'new.txt'))],
  ])('%s that git could not remove: refused by name', (_name, path, older, newer) => {
    const w = between(older, newer);
    expect(withLocked(w)).toEqual(refused(`${path} is still in the checkout and was to go; move it out of the checkout`, w));
    expect(existsSync(join(w.repo, 'sub', 'stays.txt'))).toBe(true);
    expect(readdirSync(join(w.repo, 'sub'))).toHaveLength(2);
    expect(readdirSync(w.inbox)).toEqual([]);
  });

  test('two files that git could not remove, beside one that is not what was signed: all are named, since no later run knows the two', () => {
    const w = between(put({ 'sub/one.txt': '1\n', 'sub/two.txt': '2\n', 'sub/stays.txt': 's\n', 'write.txt': 'old\n' }), (repo) => {
      for (const n of ['one.txt', 'two.txt']) unlinkSync(join(repo, 'sub', n));
      put({ 'write.txt': 'new\n' })(repo);
    });
    addForgedCopy(w, 'write.txt', 'bad\n');
    const left = 'sub/one.txt, sub/two.txt are still in the checkout and were to go; move them out of the checkout';
    const wrong = notSigned('write.txt', w).why.slice('main is at the head, but '.length);
    expect(withLocked(w)).toEqual(andTold({ ok: false, why: `main is at the head, but ${left}; ${wrong}` }, movedOut('write.txt')));
  });

  const IGNORES_CASE = [...BASELINE, 'core\tignorecase = true'];
  test.each<[string, (repo: string) => void, (repo: string) => void, string[]]>([
    [
      'a file where the head has a folder',
      put({ x: 'file\n' }),
      (repo) => {
        unlinkSync(join(repo, 'x'));
        put({ 'x/y.txt': 'y\n' })(repo);
      },
      ['x/', 'x/y.txt: y\n'],
    ],
    [
      'a folder where the head has a file',
      put({ 'x/y.txt': 'y\n' }),
      (repo) => {
        unlinkSync(join(repo, 'x', 'y.txt'));
        rmdirSync(join(repo, 'x'));
        put({ x: 'file\n' })(repo);
      },
      ['x: file\n'],
    ],
    [
      'a folder where the head has a link to another folder with a file of that name',
      put({ 'x/y.txt': 'y\n', 'other/y.txt': 'y\n' }),
      (repo) => {
        unlinkSync(join(repo, 'x', 'y.txt'));
        rmdirSync(join(repo, 'x'));
        symlinkSync('other', join(repo, 'x'));
      },
      ['other/', 'other/y.txt: y\n', 'x: other'],
    ],
    ['a file renamed only in case', put({ 'Readme.txt': 'r\n' }), (repo) => git(repo, 'mv', 'Readme.txt', 'README.txt'), ['README.txt: r\n']],
    [
      'a folder renamed only in case',
      put({ 'Docs/r.txt': 'r\n' }),
      (repo) => {
        git(repo, 'mv', 'Docs', 'between');
        git(repo, 'mv', 'between', 'docs');
      },
      ['docs/', 'docs/r.txt: r\n'],
    ],
  ])("%s: what stands there is the head's own, and it is restored", (_name, older, newer, files) => {
    const w = between(older, newer);
    expect(restore({ ...w.p, configBaseline: IGNORES_CASE } as Pins)).toMatchObject({ ok: true });
    expect(filesOf(w.repo).filter((f) => !/^[ab]\.txt: /.test(f))).toEqual(files);
  });
});
