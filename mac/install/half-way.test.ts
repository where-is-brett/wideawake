import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { ADAPTER, asIs, at, BACK, beforeTree, CUT_OFF, DEST, env, fresh, log, overallOf, put, SLOW, type Start, start, STUCK, tree, trip, whole, work, type World, WRONG } from './half-way-kit.ts';

// A stop of the install half way: signals, steps that fail, two runs at once. See half-way-kit.ts for how.

describe.each(['first', 'both'] as Start[])('a stop at any call of the change, from a %s install', (kind) => {
  test('SIGINT leaves the whole new install', () => {
    const { after, calls: total } = whole(kind);
    expect(total, 'calls of the change').toBeGreaterThanOrEqual(3);
    for (let n = 1; n <= total; n++) {
      const w = fresh(kind);
      trip(w, 'INT', n);
      asIs(w);
      const where = `INT at call ${n}: ${log(w, 'hit.log')[0]}`;
      expect(tree(w), where).toEqual(after);
      expect(existsSync(work(w)), where).toBe(false);
    }
  }, SLOW);

  test('a call that fails leaves everything as it was, or the whole new install with status 0', () => {
    const { after, calls: total } = whole(kind);
    const before = beforeTree(kind);
    let back = 0;
    for (let n = 1; n <= total; n++) {
      const w = fresh(kind);
      trip(w, 'fail', n);
      const r = asIs(w);
      const where = `fail at call ${n}: ${log(w, 'hit.log')[0]}\n${r.err}`;
      expect(existsSync(join(work(w), 'ready')), where).toBe(false);
      expect(tree(w), where).toEqual(r.code === 0 ? after : before);
      if (r.err.includes(BACK)) back++;
    }
    expect(back, 'failures that were put back').toBeGreaterThanOrEqual(2);
  }, SLOW);
});

describe('a stop of the change', () => {
  test.each(['TERM', 'HUP', 'QUIT', 'TSTP', 'PIPE'])('%s is not taken: the whole new install', (sig) => {
    const { after, calls: total } = whole('both');
    // the first call after "ready", and one in the middle
    for (const n of [1, total >> 1]) {
      const w = fresh('both');
      trip(w, sig, n);
      asIs(w);
      const where = `${sig} at call ${n}: ${log(w, 'hit.log')[0]}`;
      expect(log(w, 'hit.log'), where).toHaveLength(1);
      expect(log(w, 'stopped.log'), where).toEqual([]);
      expect(tree(w), where).toEqual(after);
    }
  }, SLOW);

  test('when putting back fails too, the run says to run again, and the next run puts back', () => {
    const { after, calls: total } = whole('both');
    const before = beforeTree('both');
    let stuck = 0;
    for (let n = 1; n <= total; n++) {
      const w = fresh('both');
      trip(w, 'fail-from', n);
      const r = asIs(w);
      const where = `fail from call ${n}: ${log(w, 'hit.log')[0]}\n${r.err}`;
      const cut = existsSync(join(work(w), 'ready'));
      if (cut) { stuck++; expect(r.err, where).toContain(STUCK); }
      trip(w, 'none', 0);
      expect(asIs(w, WRONG).code, where).toBe(1);
      expect(tree(w), where).toEqual(cut || r.code !== 0 ? before : after);
      expect(existsSync(work(w)), where).toBe(false);
    }
    expect(stuck).toBeGreaterThanOrEqual(2);
  }, SLOW);
});

describe('a stop before the change', () => {
  test('what an earlier run left staged is emptied, and the install goes on', () => {
    const w = start('upgrade');
    put(join(work(w), 'prog', 'courier'), 'half a file');
    put(join(work(w), '.hidden'), 'x');
    chmodSync(work(w), 0o700);
    const r = asIs(w);
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(r.out).not.toContain(CUT_OFF);
    expect(tree(w)).toEqual(whole('upgrade').after);
    expect(existsSync(work(w))).toBe(false);
  });
});

describe('a terminal that sends SIGINT to the whole group', () => {
  test('during the change: the programs the installer starts do not take it, and the new install is whole', async () => {
    const { after, calls: total } = whole('both');
    let hits = 0;
    for (const n of [1, total >> 1]) {
      const w = fresh('both');
      trip(w, 'group', n);
      const child = spawn('/bin/zsh', ['-f', '-c', 'print $$ > "$1"; shift; exec /usr/bin/env "$@"', '_', join(w.root, 'pgid'), ...env(w), w.copy, '--as-is', '--prefix', w.prefix, w.checkout, ADAPTER, overallOf('two')], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout!.resume();
      child.stderr!.resume();
      await new Promise((done) => child.on('close', done));
      expect(tree(w), `call ${n}: ${log(w, 'hit.log')[0]}`).toEqual(after);
      hits += log(w, 'hit.log').length;
    }
    expect(hits).toBe(2);
  }, SLOW);
});

describe('one run at a time', () => {
  test('a run while another holds the lock is refused and changes nothing, what that one staged included', async () => {
    const w = start('upgrade');
    put(join(work(w), 'lock'), '');
    put(join(work(w), 'prog', 'courier'), 'half a file');
    chmodSync(work(w), 0o700);
    const mark = join(w.root, 'held');
    const holder = spawn('/bin/zsh', ['-f', '-c', 'zmodload zsh/system zsh/zselect; zsystem flock -f fd "$1" || exit 1; : > "$2"; zselect -t 6000', '_', join(work(w), 'lock'), mark], { stdio: 'ignore' });
    try {
      for (let i = 0; i < 200 && !existsSync(mark); i++) await new Promise((r) => setTimeout(r, 25));
      expect(existsSync(mark)).toBe(true);
      const before = tree(w);
      const r = asIs(w);
      expect(r).toMatchObject({ code: 1, out: '', err: 'wideawake-install: refused: another run of this installer is at work\n' });
      expect(tree(w)).toEqual(before);
      expect(readFileSync(join(work(w), 'prog', 'courier'), 'utf8')).toBe('half a file');
    } finally {
      holder.kill();
      await new Promise((done) => holder.on('close', done));
    }
    expect(asIs(w).code).toBe(0);
  });

  test.each([
    ['a link', (w: World) => { mkdirSync(join(w.root, 'elsewhere'), { mode: 0o700 }); symlinkSync(join(w.root, 'elsewhere'), work(w)); }],
    ['open to others', (w: World) => { mkdirSync(work(w)); chmodSync(work(w), 0o777); }],
  ])('a working folder that is %s is refused', (_n, plant) => {
    const w = fresh('first');
    plant(w);
    const r = asIs(w);
    expect(r.code).toBe(1);
    expect(r.err).toContain('refused');
    expect(existsSync(at(w, DEST))).toBe(false);
  });
});
