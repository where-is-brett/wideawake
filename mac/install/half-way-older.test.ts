import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { AGENTS, asIs, at, BACK, beforeTree, CUT_OFF, fresh, LIBEXEC, load, loaded, log, NEW_JOBS, OLDER, older, OLDER_JOBS, plist, put, real, SLOW, tree, trip, whole, work, type World, world, WRONG } from './half-way-kit.ts';

// An older install under another name: the new one takes its place in the same run.

describe('an older install under another name', () => {
  test('is stopped and its job files moved into its folder before any new job is loaded', () => {
    const w = fresh('older');
    load(w, ...OLDER_JOBS);
    const r = real(w);
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(r.out).toContain(`in place\nthe older install ${OLDER} is stopped; its files are kept in ${LIBEXEC}/${OLDER}\n`);
    expect(loaded(w)).toEqual(NEW_JOBS);
    expect(readdirSync(at(w, AGENTS)).sort()).toEqual(NEW_JOBS.map((l) => `${l}.plist`));
    for (const job of ['courier', 'wake']) expect(readFileSync(at(w, `${LIBEXEC}/${OLDER}/local.${OLDER}.${job}.plist`), 'utf8')).toBe(plist(OLDER, job));
    expect(log(w, 'bootstrap.log')).toEqual(NEW_JOBS.map((l) => `${l} with ${NEW_JOBS.map((n) => `${n}.plist `).join('')}`));
    const c = log(w, 'launchctl.log');
    for (const l of OLDER_JOBS) expect(c.indexOf(`bootout gui/501/${l}`)).toBeGreaterThan(-1);
    expect(log(w, 'both.log')).toEqual([]);
    // written to the disk before the switch is set
    expect(log(w, 'sync.log')[0]).toBe('not-ready');
    expect(existsSync(work(w))).toBe(false);
  });

  test('launchd is asked in this order: the older jobs known, stopped and gone, and only then the new two', () => {
    const w = fresh('older');
    load(w, ...OLDER_JOBS);
    expect(real(w)).toMatchObject({ code: 0, err: '' });
    const ag = at(w, AGENTS);
    expect(log(w, 'launchctl.log')).toEqual([
      // what is loaded is noted first, the older jobs and then its own
      ...OLDER_JOBS.map((l) => `print gui/501/${l}`),
      ...NEW_JOBS.map((l) => `print gui/501/${l}`),
      ...OLDER_JOBS.map((l) => `bootout gui/501/${l}`),
      ...OLDER_JOBS.map((l) => `print gui/501/${l}`),
      'print-disabled gui/501',
      ...NEW_JOBS.flatMap((l) => [`bootout gui/501/${l}`, `bootstrap gui/501 ${ag}/${l}.plist`]),
    ]);
  });

  test('as-is, its job files are moved and launchd is not asked', () => {
    const w = fresh('older');
    const r = asIs(w);
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(readdirSync(at(w, AGENTS)).sort()).toEqual(NEW_JOBS.map((l) => `${l}.plist`));
    for (const f of ['launchctl.log', 'sync.log', 'chown.log']) expect(log(w, f)).toEqual([]);
  });

  test('a job that goes away after a second: the install goes on', () => {
    const w = fresh('older');
    load(w, ...OLDER_JOBS);
    writeFileSync(join(w.root, 'late', OLDER_JOBS[1]!), '2');
    expect(real(w)).toMatchObject({ code: 0, err: '' });
    expect(loaded(w)).toEqual(NEW_JOBS);
  });

  test('a job that goes away only after the wait: refused, and both are loaded again at the end', () => {
    const w = fresh('both');
    load(w, ...OLDER_JOBS);
    writeFileSync(join(w.root, 'late', OLDER_JOBS[1]!), '4');
    const before = tree(w);
    const r = real(w);
    expect(r.err).toBe(`wideawake-install: refused: a job of the older install ${OLDER} does not stop; no file has changed\n`);
    expect(tree(w)).toEqual(before);
    expect(loaded(w)).toEqual(OLDER_JOBS);
    expect(log(w, 'bootstrap.log').map((l) => l.split(' ')[0])).toEqual(OLDER_JOBS);
  });

  test('when launchd gives no answer on an older job, it is refused before anything changes', () => {
    const w = fresh('older');
    load(w, ...OLDER_JOBS);
    writeFileSync(join(w.root, 'broken', OLDER_JOBS[0]!), '');
    const before = tree(w);
    const r = real(w);
    expect(r.code).toBe(1);
    expect(r.err).toBe(`wideawake-install: refused: launchd does not say whether ${OLDER_JOBS[0]} is loaded; no file has changed\n`);
    expect(tree(w)).toEqual(before);
    expect(loaded(w)).toEqual(OLDER_JOBS);
    expect(log(w, 'launchctl.log').filter((l) => l.startsWith('bootout'))).toEqual([]);
    expect(existsSync(work(w))).toBe(false);
  });

  test('when launchd gives no answer on one of its own, it is refused too, so that a later failure cannot stop a job it did not know of', () => {
    const w = fresh('upgrade');
    load(w, ...NEW_JOBS);
    writeFileSync(join(w.root, 'broken', NEW_JOBS[0]!), '');
    const before = tree(w);
    const r = real(w);
    expect(r.code).toBe(1);
    expect(r.err).toBe(`wideawake-install: refused: launchd does not say whether ${NEW_JOBS[0]} is loaded; no file has changed\n`);
    expect(tree(w)).toEqual(before);
    expect(loaded(w)).toEqual(NEW_JOBS);
    expect(log(w, 'launchctl.log').filter((l) => l.startsWith('bootout'))).toEqual([]);
  });

  test('an older job that launchd says nothing clear of after it was told to stop does not count as gone', () => {
    const w = fresh('older');
    load(w, ...OLDER_JOBS);
    writeFileSync(join(w.root, 'mute', OLDER_JOBS[0]!), '');
    const before = tree(w);
    const r = real(w);
    expect(r.code).toBe(1);
    expect(r.err).toBe(`wideawake-install: refused: a job of the older install ${OLDER} does not stop; no file has changed\n`);
    expect(tree(w)).toEqual(before);
    expect(log(w, 'bootstrap.log').filter((l) => l.startsWith('local.wideawake.'))).toEqual([]);
  });

  test.each([
    ['a file', (f: string) => put(f, 'a copy kept by hand\n', 0o644)],
    ['a folder', (f: string) => { mkdirSync(f); }],
    ['a link to nowhere', (f: string) => symlinkSync('nowhere', f)],
  ])('%s already in its folder under the name of a job file is not written over', (_n, plant) => {
    const w = fresh('older');
    const f = at(w, `${LIBEXEC}/${OLDER}/local.${OLDER}.wake.plist`);
    plant(f);
    const before = tree(w);
    const r = real(w);
    expect(r.code).toBe(1);
    expect(r.err).toBe(`wideawake-install: refused: ${f} is there already\n`);
    expect(tree(w)).toEqual(before);
  });

  test('chown is asked for the program folder it makes and for the staged files', () => {
    const w = world();
    expect(real(w)).toMatchObject({ code: 0, err: '' });
    expect(log(w, 'chown.log')).toEqual([`chown root:wheel ${at(w, LIBEXEC)}`, `chown -R root:wheel ${work(w)}/prog ${work(w)}/agents`]);
  });

  test('a job that does not stop: nothing is changed, and what was stopped is loaded again', () => {
    const w = fresh('both');
    load(w, ...OLDER_JOBS);
    writeFileSync(join(w.root, 'stubborn', OLDER_JOBS[1]!), '');
    const before = tree(w);
    const r = real(w);
    expect(r.code).toBe(1);
    expect(r.err).toBe(`wideawake-install: refused: a job of the older install ${OLDER} does not stop; no file has changed\n`);
    expect(tree(w)).toEqual(before);
    expect(loaded(w)).toEqual(OLDER_JOBS);
    expect(log(w, 'bootstrap.log').map((l) => l.split(' ')[0])).toEqual([OLDER_JOBS[0]]);
    expect(existsSync(work(w))).toBe(false);
  });

  test('a call of the change that fails: only a job that was loaded is loaded again, and the two installs never lie there together', () => {
    const before = beforeTree('older');
    const total = whole('older').calls;
    let back = 0;
    // the second older job file's move, and the last new job file's: by then what is older has left
    for (const n of [2, total - 2]) {
      const w = fresh('older');
      load(w, OLDER_JOBS[0]!);
      trip(w, 'fail', n);
      const first = real(w);
      const where = `fail at call ${n}: ${log(w, 'hit.log')[0]}\n${first.err}`;
      expect(log(w, 'both.log'), where).toEqual([]);
      expect(log(w, 'bootstrap.log').filter((l) => l.startsWith(OLDER_JOBS[1]!)), where).toEqual([]);
      if (first.err.includes(BACK)) {
        back++;
        expect(tree(w), where).toEqual(before);
        expect(loaded(w), where).toEqual([OLDER_JOBS[0]]);
      }
    }
    expect(back).toBe(2);
  }, SLOW);

  test('putting back names each job that was not loaded before and so stays stopped', () => {
    const stays = (l: string) => `${l} was not loaded before this install, and stays stopped until the next login`;
    const all = [...OLDER_JOBS, ...NEW_JOBS];
    for (const before of [[], [OLDER_JOBS[0]!, NEW_JOBS[1]!], all]) {
      const w = fresh('both');
      load(w, ...before);
      trip(w, 'fail', 4);
      const r = real(w);
      expect(r.err).toContain(BACK);
      expect(r.out.split('\n').filter((l) => l.includes('stays stopped')).sort()).toEqual(all.filter((l) => !before.includes(l)).map(stays).sort());
      expect(loaded(w)).toEqual([...before].sort());
    }
    // a login since the cut has loaded one that was stopped: nothing untrue is said of it
    const cut = fresh('older');
    trip(cut, 'kill-before', 1);
    real(cut);
    expect(existsSync(join(work(cut), 'ready'))).toBe(true);
    load(cut, OLDER_JOBS[0]!);
    trip(cut, 'none', 0);
    expect(real(cut, WRONG).out.split('\n').filter((l) => l.includes('stays stopped'))).toEqual([stays(OLDER_JOBS[1]!)]);
    // a first install: its own jobs were not there before, so there is nothing to say of them
    const w = fresh('older');
    load(w, ...OLDER_JOBS);
    trip(w, 'fail', 4);
    const r = real(w);
    expect(r.err).toContain(BACK);
    expect(r.out).not.toContain('stays stopped');
  });

  test('put back although its account cannot be loaded into now: the files are back, and the run says when they load', () => {
    const w = fresh('older');
    load(w, ...OLDER_JOBS);
    const before = tree(w);
    writeFileSync(join(w.root, 'no-bootstrap'), '');
    trip(w, 'kill-before', 4);
    real(w);
    expect(existsSync(join(work(w), 'ready'))).toBe(true);
    trip(w, 'none', 0);
    const r = real(w, WRONG);
    expect(r.out).toContain(CUT_OFF);
    expect(r.err).toBe('');
    expect(tree(w)).toEqual(before);
  });

  test('a job file in its folder that was not in LaunchAgents is not put there by putting back', () => {
    const w = fresh('older');
    const wake = `local.${OLDER}.wake.plist`;
    rmSync(at(w, `${AGENTS}/${wake}`));
    put(at(w, `${LIBEXEC}/${OLDER}/${wake}`), 'a copy kept by hand\n', 0o644);
    const before = tree(w);
    trip(w, 'fail', 4);
    const r = asIs(w);
    expect(r.err).toContain(BACK);
    expect(tree(w)).toEqual(before);
  });

  test.each(['', 'uid=500\n', 'uid=x\n'])('one whose settings name no account (%j) is refused, and nothing is changed', (uid) => {
    const w = fresh('first');
    older(w, { uid });
    const before = tree(w);
    const r = real(w);
    expect(r.code).toBe(1);
    expect(r.err).toBe(`wideawake-install: refused: ${at(w, `${LIBEXEC}/${OLDER}/settings`)} names no account\n`);
    expect(tree(w)).toEqual(before);
    expect(log(w, 'launchctl.log')).toEqual([]);
  });

  test.each([
    ['whose folder is missing', (w: World) => { rmSync(at(w, `${LIBEXEC}/${OLDER}`), { recursive: true, force: true }); }],
    ['whose folder others can write', (w: World) => { chmodSync(at(w, `${LIBEXEC}/${OLDER}`), 0o775); }],
    ['whose folder is a link', (w: World) => { const d = at(w, `${LIBEXEC}/${OLDER}`); spawnSync('/bin/mv', [d, join(w.root, 'moved')]); symlinkSync(join(w.root, 'moved'), d); }],
    ['whose job files are links', (w: World) => {
      for (const job of ['courier', 'wake']) {
        const f = at(w, `${AGENTS}/local.${OLDER}.${job}.plist`);
        put(join(w.root, `${job}.plist`), plist(OLDER, job));
        rmSync(f);
        symlinkSync(join(w.root, `${job}.plist`), f);
      }
    }],
    ['whose job files start something else', (w: World) => {
      for (const job of ['courier', 'wake']) writeFileSync(at(w, `${AGENTS}/local.${OLDER}.${job}.plist`), plist('another', job));
    }],
  ])('a job file %s is left alone', (_n, spoil) => {
    const w = fresh('older');
    load(w, ...OLDER_JOBS);
    spoil(w);
    const before = tree(w).filter((l) => l.includes(OLDER));
    const r = real(w);
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(r.out).not.toContain('older install');
    expect(tree(w).filter((l) => l.includes(OLDER))).toEqual(before);
    expect(loaded(w)).toEqual([...OLDER_JOBS, ...NEW_JOBS]);
  });

  test.each(['Made-up', 'made.up', '-made'])('a job file of a name of another shape (%s) is left alone', (name) => {
    const w = fresh('first');
    older(w, { name });
    const before = tree(w).filter((l) => l.includes(name));
    const r = asIs(w);
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(tree(w).filter((l) => l.includes(name))).toEqual(before);
  });
});
