import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { AGENTS, at, beforeTree, CUT_OFF, fresh, load, loaded, log, login, NEW_JOBS, OLDER, OLDER_JOBS, real, SLOW, type Start, STUCK, tree, trip, whole, work, type World, world, WRONG } from './half-way-kit.ts';

// An install killed half way, a login after it, and the next run, which puts back what was there.

// A kill, then a login, which loads what then lies in LaunchAgents, then the next run.
describe.each(['first', 'older', 'both'] as Start[])('killed at any call of the change, from a %s install', (kind) => {
  test('the next run leaves the old tree with the old jobs loaded, or the whole new one', () => {
    const { after, calls: total } = whole(kind);
    const before = beforeTree(kind);
    const old = fresh(kind);
    login(old);
    const jobs = loaded(old);
    const seen = new Set<string>();
    // a kill after a call is the kill before the next one, so only the last needs both
    for (const [how, n] of [...Array.from({ length: total }, (_, i) => ['kill-before', i + 1] as const), ['kill-after', total] as const]) {
      const w = fresh(kind);
      login(w);
      trip(w, how, n);
      real(w);
      const where = `${how} call ${n}: ${log(w, 'hit.log')[0]}`;
      const cut = existsSync(join(work(w), 'ready'));
      trip(w, 'none', 0);
      if (cut) login(w);
      const r = real(w, WRONG);
      expect(r.code, where).toBe(1);
      expect(r.out.includes(CUT_OFF), where).toBe(cut);
      expect([JSON.stringify(before), JSON.stringify(after)], where).toContain(JSON.stringify(tree(w)));
      expect(existsSync(work(w)), where).toBe(false);
      if (cut) {
        expect(tree(w), where).toEqual(before);
        expect(loaded(w), where).toEqual(jobs);
      }
      // the two installs' job files never lie there together, unless they did before
      if (kind === 'older') expect(log(w, 'both.log'), where).toEqual([]);
      seen.add(cut ? 'put back' : 'left');
    }
    expect([...seen].sort()).toEqual(['left', 'put back']);
  }, SLOW);
});

// The latest cut that leaves something to put back: just before the change is made final, with all of it done.
// Made once; each row gets a copy of the Mac as it was left, with the jobs launchd then had.
let cutOnce: World | undefined;
function theCut(): World {
  for (let n = whole('both').calls; n > 0 && !cutOnce; n--) {
    const w = fresh('both');
    login(w);
    trip(w, 'kill-before', n);
    real(w);
    if (existsSync(join(work(w), 'ready'))) cutOnce = w;
  }
  if (!cutOnce) throw new Error('no cut leaves anything to put back');
  return cutOnce;
}
function cutAtTheEnd(): World {
  const from = theCut();
  const w = world();
  rmSync(w.prefix, { recursive: true });
  expect(spawnSync('/bin/cp', ['-Rp', from.prefix, w.prefix]).status).toBe(0);
  load(w, ...loaded(from));
  return w;
}

describe('putting back a cut-off run, itself stopped at any call', () => {
  test.each(['INT', 'kill-before', 'fail'])('%s: the old install stands whole, at once or after the next run', (how) => {
    const before = beforeTree('both');
    let hits = 0;
    for (let m = 1; m <= 40; m++) {
      const w = cutAtTheEnd();
      trip(w, how, m);
      real(w, WRONG);
      if (log(w, 'hit.log').length === 0) break;
      const where = `${how} at call ${m}: ${log(w, 'hit.log')[0]}`;
      // a signal is not taken, so nothing more is needed
      if (how !== 'INT') {
        trip(w, 'none', 0);
        expect(real(w, WRONG).code, where).toBe(1);
        expect(existsSync(work(w)), where).toBe(false);
      }
      expect(tree(w), where).toEqual(before);
      expect(loaded(w), where).toEqual([...OLDER_JOBS, ...NEW_JOBS]);
      hits++;
    }
    expect(hits).toBeGreaterThan(5);
  }, SLOW);

  test.each(['TERM', 'HUP'])('%s at a call of it is not taken', (sig) => {
    const w = cutAtTheEnd();
    trip(w, sig, 2);
    real(w, WRONG);
    expect(log(w, 'hit.log')).toHaveLength(1);
    expect(tree(w)).toEqual(beforeTree('both'));
  }, SLOW);

  test('a new job that was loaded by a login and does not stop: no file is moved, and the next run tries again', () => {
    const w = cutAtTheEnd();
    const older = [...OLDER_JOBS];
    for (const l of loaded(w)) rmSync(join(w.root, 'loaded', l));
    load(w, ...NEW_JOBS);
    // as if neither was loaded before the cut
    spawnSync('/bin/rm', ['-rf', join(work(w), 'own/loaded')]);
    mkdirSync(join(work(w), 'own/loaded'));
    writeFileSync(join(w.root, 'stubborn', NEW_JOBS[0]!), '');
    const cutTree = tree(w);
    const r = real(w, WRONG);
    expect(r.err).toBe(STUCK);
    expect(tree(w)).toEqual(cutTree);
    expect(existsSync(join(work(w), 'ready'))).toBe(true);
    rmSync(join(w.root, 'stubborn', NEW_JOBS[0]!));
    expect(real(w, WRONG).out).toContain(CUT_OFF);
    expect(tree(w)).toEqual(beforeTree('both'));
    expect(loaded(w)).toEqual(older);
  });

  test('what is noted is names: every mark is an empty file, and each old job file is moved, not copied', () => {
    const w = fresh('both');
    login(w);
    const inode = (f: string) => lstatSync(f).ino;
    const was = NEW_JOBS.map((l) => inode(at(w, `${AGENTS}/${l}.plist`)));
    trip(w, 'kill-before', whole('both').calls - 1);
    real(w);
    expect(existsSync(join(work(w), 'ready'))).toBe(true);
    expect(NEW_JOBS.map((l) => inode(join(work(w), 'old', `${l}.plist`)))).toEqual(was);
    const marks = [
      ...NEW_JOBS.map((l) => `own/loaded/${l}`), 'own/uid/501',
      ...OLDER_JOBS.flatMap((l) => [`older/${OLDER}/file/${l}.plist`, `older/${OLDER}/loaded/${l}`]),
      `older/${OLDER}/uid/501`,
    ];
    for (const m of marks) expect(lstatSync(join(work(w), m)).size, m).toBe(0);
  });
});
