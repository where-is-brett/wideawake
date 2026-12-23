import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { appendLine, GENESIS_PREV, headOf, readChain, type LedgerLine } from './ledger.ts';
import type { Pins } from './pins.ts';
import { restore } from './restore.ts';
import { fingerprint, testKeyPair } from './sign.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';

afterEach(cleanTmp);

const IDENT = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.test' };
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('/usr/bin/git', args, {
    cwd,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: cwd, DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...IDENT },
  }).trim();

function commit(repo: string, file: string, text: string): string {
  writeFileSync(join(repo, file), text);
  git(repo, 'add', file);
  git(repo, 'commit', '-q', '-m', text);
  return git(repo, 'rev-parse', 'HEAD');
}

const BASELINE = ['core\trepositoryformatversion = 0', 'core\tbare = false'];

function world() {
  const dir = realpathSync(makeTmp('restore'));
  const repo = join(dir, 'repo');
  const outbox = join(dir, 'outbox');
  const inbox = join(dir, 'inbox');
  for (const d of [repo, outbox, inbox]) mkdirSync(d);
  git(repo, 'init', '-q', '-b', 'main');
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

  test('a branch Main beside a packed main: refused, and not told as restored', () => {
    const w = world();
    const hand = commit(w.repo, 'hand.txt', 'hand');
    git(w.repo, 'pack-refs', '--all');
    git(w.repo, 'update-ref', 'refs/heads/Main', w.c1);
    // On a disk that ignores case, git now looks main up as Main: the checkout at that commit is clean.
    git(w.repo, 'reset', '-q', '--hard', w.c1);
    const r = restore(w.p);
    expect(r.ok).toBe(false);
    expect((r as { why: string }).why).toMatch(/^a branch has the name main in other letters: refs\/heads\/Main; .*main is unchanged$/);
    expect(git(w.repo, 'branch', '--list', 'stray/*')).toBe('');
    expect(readFileSync(join(w.repo, '.git', 'packed-refs'), 'utf8')).toContain(`${hand} refs/heads/main`);
  });

  test('only a branch Main, which a disk that ignores case also finds as main: refused in the same words', () => {
    const w = world();
    renameSync(join(w.repo, '.git', 'refs', 'heads', 'main'), join(w.repo, '.git', 'refs', 'heads', 'aside'));
    renameSync(join(w.repo, '.git', 'refs', 'heads', 'aside'), join(w.repo, '.git', 'refs', 'heads', 'Main'));
    const r = restore(w.p);
    expect((r as { why: string }).why).toMatch(/^a branch has the name main in other letters: refs\/heads\/Main; /);
    expect(git(w.repo, 'for-each-ref', '--format=%(objectname) %(refname)')).toBe(`${w.c1} refs/heads/Main`);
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
