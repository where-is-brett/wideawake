import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fakeBin } from './courier/harness.ts';
import { createHash } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { check, markerPathRefusal, plant, refusalLine, remove, type Options } from './selftest.ts';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function world(): { root: string; o: Options; user: string } {
  const root = mkdtempSync(join(tmpdir(), 'wideawake-markers-'));
  roots.push(root);
  const home = join(root, 'home');
  const base = join(home, 'Shared', 'wideawake');
  const user = join(root, 'usertmp');
  for (const d of [join(base, 'state'), user]) mkdirSync(d, { recursive: true });
  const bin = fakeBin(root, { launchctl: 'exit 0', ps: 'echo unknown' });
  const o: Options = {
    home, prefix: join(root, 'prefix'), base, tmp: user,
    markerFolders: [join(home, 'Shared', 'wideawake-marker')],
    launchctl: join(bin, 'launchctl'), ps: join(bin, 'ps'), courier: '/nonexistent', owner: process.getuid!(), psSeconds: 0,
  };
  return { root, o, user };
}

const tree = (dir: string): string[] => {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      out.push(p);
      if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out.sort();
};

describe('the marker scripts live in the account temp folder', () => {
  it('writes every marker script under the account temp folder, and none under the base', async () => {
    const { o, user } = world();
    await plant(o);
    expect(existsSync(join(o.base, 'state', 'selftest-markers'))).toBe(false);
    const hook = JSON.parse(readFileSync(join(o.home, '.claude', 'settings.json'), 'utf8')).hooks.SessionStart[0].hooks[0].command as string;
    expect(hook.startsWith(`${user}/`)).toBe(true);
    expect(existsSync(hook)).toBe(true);
    const mcp = JSON.parse(readFileSync(join(o.home, '.claude.json'), 'utf8')).mcpServers['wideawake-marker'].command as string;
    expect(mcp.startsWith(`${user}/`)).toBe(true);
    const dirOf = hook.slice(0, hook.lastIndexOf('/'));
    for (const f of ['.zshenv', '.zprofile', '.gitconfig']) {
      expect(readFileSync(join(o.home, f), 'utf8')).toContain(`${dirOf}/`);
    }
    expect(readdirSync(dirOf)).toContain('trip');
  });

  it('remove clears what plant made in the new place', async () => {
    const { o, user } = world();
    await plant(o);
    const hook = JSON.parse(readFileSync(join(o.home, '.claude', 'settings.json'), 'utf8')).hooks.SessionStart[0].hooks[0].command as string;
    const dirOf = hook.slice(0, hook.lastIndexOf('/'));
    expect(existsSync(dirOf)).toBe(true);
    await remove(o);
    expect(existsSync(dirOf)).toBe(false);
    expect(tree(user)).toEqual([]);
    expect(existsSync(join(o.home, '.zshenv'))).toBe(false);
  });
});

describe('a marker script path under a writable folder is refused', () => {
  const o = { home: '/h', base: '/h/Shared/wideawake', markerFolders: ['/h/Shared/mk', '/h/Other/mk'] } as unknown as Options;
  const user = '/var/folders/zz/T';
  it.each([
    ['under the base', '/h/Shared/wideawake/state/x/trip'],
    ['under the sessions\' projects folder under the home', '/h/Projects/a/trip'],
    ['under the parent of a marker folder', '/h/Other/a/trip'],
    ['under a marker folder', '/h/Shared/mk/trip'],
    ['outside the account temp folder', '/elsewhere/trip'],
  ])('refuses %s', (_n, p) => {
    expect(markerPathRefusal(p, o, user)).toMatch(/refused/);
  });
  it('refuses a path under a $TMPDIR that is not the account temp folder', () => {
    const saved = process.env['TMPDIR'];
    process.env['TMPDIR'] = '/private/tmp/made-up-502';
    try {
      expect(markerPathRefusal('/private/tmp/made-up-502/x/trip', o, user)).toMatch(/refused/);
    } finally {
      if (saved === undefined) delete process.env['TMPDIR'];
      else process.env['TMPDIR'] = saved;
    }
  });
  it('allows a path under the account temp folder', () => {
    expect(markerPathRefusal(`${user}/wideawake-selftest-bins-0123456789abcdef/trip`, o, user)).toBeNull();
  });
  it('refuses a path that climbs out with ..', () => {
    expect(markerPathRefusal(`${user}/../../h/Projects/trip`, o, user)).toMatch(/refused/);
  });
});

describe('plant fails closed', () => {
  it.each([['fails', 'exit 1'], ['prints nothing', 'exit 0'], ['prints a relative path', 'echo tmp/']])('when getconf %s, nothing is written', async (_n, body) => {
    const { root, o } = world();
    const bin = fakeBin(join(root, 'gc'), { getconf: body });
    const { tmp: _tmp, ...rest } = o;
    const before = tree(root);
    await expect(plant({ ...rest, getconf: join(bin, 'getconf') })).rejects.toThrow(/DARWIN_USER_TEMP_DIR/);
    expect(tree(root).filter((p) => !p.startsWith(join(root, 'gc')))).toEqual(before.filter((p) => !p.startsWith(join(root, 'gc'))));
    expect(spawnSync('/bin/test', ['-e', join(o.home, '.zshenv')]).status).not.toBe(0);
  });
});

describe('the markers data folder lives beside the scripts', () => {
  const planted = async (): Promise<{ root: string; o: Options; user: string; dataDir: string; hook: string }> => {
    const w = world();
    await plant(w.o);
    const curl = readFileSync(join(w.o.home, '.curlrc'), 'utf8');
    const out = /output = "([^"]+)"/.exec(curl)![1]!;
    const hook = JSON.parse(readFileSync(join(w.o.home, '.claude', 'settings.json'), 'utf8')).hooks.SessionStart[0].hooks[0].command as string;
    return { ...w, dataDir: out.slice(0, out.lastIndexOf('/')), hook };
  };

  it('points .curlrc and the helper at the account temp folder, never at the base', async () => {
    const { o, user, dataDir, hook } = await planted();
    expect(dataDir.startsWith(`${user}/`)).toBe(true);
    expect(existsSync(join(o.base, 'state', 'markers'))).toBe(false);
    expect(spawnSync(hook, { timeout: 60_000}).status).toBe(0);
    expect(readdirSync(dataDir)).toContain('h6-hook');
    expect(existsSync(join(o.base, 'state', 'markers'))).toBe(false);
  });

  it('remove clears the markers a run left, in the new place', async () => {
    const { o, user, dataDir, hook } = await planted();
    expect(spawnSync(hook, { timeout: 60_000}).status).toBe(0);
    expect(existsSync(join(dataDir, 'h6-hook'))).toBe(true);
    await remove(o);
    expect(existsSync(dataDir)).toBe(false);
    expect(tree(user)).toEqual([]);
  });

  it('plant refuses, touching nothing, when the data path would fall under a session-writable folder', async () => {
    const w = world();
    const o: Options = { ...w.o, tmp: join(w.o.base, 'state', 'tmp') };
    mkdirSync(o.tmp!, { recursive: true });
    const before = tree(w.root);
    await expect(plant(o)).rejects.toThrow(/refused/);
    expect(tree(w.root)).toEqual(before);
    expect(existsSync(join(o.home, '.zshenv'))).toBe(false);
  });

  it('a link at a marker file is replaced, never followed', async () => {
    const { root, dataDir, hook } = await planted();
    const decoy = join(root, 'decoy');
    writeFileSync(decoy, '');
    symlinkSync(decoy, join(dataDir, 'h6-hook'));
    expect(spawnSync(hook, { timeout: 60_000}).status).toBe(0);
    expect(readFileSync(decoy, 'utf8')).toBe('');
    const st = lstatSync(join(dataDir, 'h6-hook'));
    expect(st.isSymbolicLink()).toBe(false);
    expect(readFileSync(join(dataDir, 'h6-hook'), 'utf8')).toMatch(/^pid=/);
  });

  it('a link in place of the data folder is refused, never followed', async () => {
    const { root, dataDir, hook } = await planted();
    const decoyDir = join(root, 'decoy-dir');
    mkdirSync(decoyDir);
    renameSync(dataDir, `${dataDir}.moved`);
    symlinkSync(decoyDir, dataDir);
    expect(spawnSync(hook, { timeout: 60_000}).status).toBe(0);
    expect(readdirSync(decoyDir)).toEqual([]);
  });

  it('a link in place of the scripts folder is only removed as a link, and its target is left alone', async () => {
    const { root, o, dataDir } = await planted();
    const bins = dirname(dataDir);
    const decoyDir = join(root, 'decoy-bins');
    mkdirSync(decoyDir);
    writeFileSync(join(decoyDir, 'keep'), 'x');
    renameSync(bins, `${bins}.moved`);
    symlinkSync(decoyDir, bins);
    await remove(o).catch(() => undefined);
    expect(readFileSync(join(decoyDir, 'keep'), 'utf8')).toBe('x');
  });
});

const pointerOf = (o: Options): string => join(o.base, 'state', 'selftest-backup-path');
const bdirOf = (o: Options): string => readFileSync(pointerOf(o), 'utf8').trim();
const tokenOf = (o: Options): string => (JSON.parse(readFileSync(join(bdirOf(o), 'manifest.json'), 'utf8')) as { token: string }).token;

describe('remove reads the pointer once and trusts only the folder it checked', () => {
  // Construction: the code reads the pointer one time, before any other call (the getconf in its checks, which this
  // fake uses to swap the pointer), and uses only that checked folder afterwards. A swap in between must change nothing.
  it('a pointer swapped after the read is never followed: the forged record is not run', async () => {
    const w = world();
    writeFileSync(join(w.o.home, '.zshenv'), 'export KEEP=1\n');
    await plant(w.o);
    const zshenv = readFileSync(join(w.o.home, '.zshenv'), 'utf8');
    const forgedDir = join(w.user, `wideawake-selftest-backup-${'b'.repeat(16)}`);
    mkdirSync(forgedDir, { mode: 0o700 });
    chmodSync(forgedDir, 0o700);
    const forged = { token: 'b'.repeat(16), entries: [{ kind: 'file', path: join(w.o.home, '.zshenv'), backup: null, mode: null, how: 'owned', wrote: createHash('sha256').update(zshenv).digest('hex') }] };
    writeFileSync(join(forgedDir, 'manifest.json'), JSON.stringify(forged));
    const arm = join(w.root, 'arm');
    writeFileSync(arm, '');
    const bin = fakeBin(join(w.root, 'gc'), { getconf: `if [ -e '${arm}' ]; then rm '${arm}'; printf '%s' '${forgedDir}' > '${pointerOf(w.o)}'; fi\nprintf '%s/\\n' '${w.user}'` });
    const { tmp: _t, ...rest } = w.o;
    const o: Options = { ...rest, getconf: join(bin, 'getconf') };
    await expect(remove(o)).rejects.toThrow(/refused/); // the forged folder is also a second backup folder, so it is refused outright
    expect(readFileSync(join(w.o.home, '.zshenv'), 'utf8')).toBe(zshenv); // the forged record, which would delete it, was not run
    expect(existsSync(forgedDir)).toBe(true);
  });

  const refused = async (mutate: (w: ReturnType<typeof world>, bdir: string) => void): Promise<void> => {
    const w = world();
    await plant(w.o);
    mutate(w, bdirOf(w.o));
    const before = tree(w.root);
    await expect(remove(w.o)).rejects.toThrow(/record is unusable|refused/);
    expect(tree(w.root)).toEqual(before);
  };
  it('refuses a backup folder that is a link', () => refused((w, b) => { renameSync(b, `${b}.real`); symlinkSync(`${b}.real`, b); }));
  it('refuses a backup folder not mode 700', () => refused((_w, b) => chmodSync(b, 0o755)));
  it('refuses a manifest whose token is not the folder\'s own', () => refused((_w, b) => {
    const m = JSON.parse(readFileSync(join(b, 'manifest.json'), 'utf8'));
    m.token = '0'.repeat(16);
    writeFileSync(join(b, 'manifest.json'), JSON.stringify(m));
  }));
  it('refuses a pointer at a folder outside the account temp folder', () => refused((w) => {
    const f = join(w.root, 'elsewhere');
    mkdirSync(f, { mode: 0o700 });
    writeFileSync(pointerOf(w.o), f);
  }));
});

describe('check never reads an unusable record as no marker tripped', () => {
  const lines = async (o: Options): Promise<string[]> => (await check(o)).lines;
  const h = (ls: string[], k: string): string[] => ls.filter((l) => l.includes(` ${k} `) && /^(ok|FAIL) /.test(l));
  const unusable = async (o: Options): Promise<void> => {
    const ls = await lines(o);
    for (const k of ['H6', 'H7']) {
      const hl = ls.filter((l) => l.startsWith(`FAIL ${k} `) || l.startsWith(`ok ${k} `));
      expect(hl[0]).toMatch(/^FAIL .*plant record is unusable/);
    }
    expect(ls.join('\n')).not.toMatch(/^ok H[67] /m);
    void h;
  };
  it('a deleted pointer', async () => {
    const w = world();
    await plant(w.o);
    rmSync(pointerOf(w.o));
    await unusable(w.o);
  });
  it('a repointed pointer', async () => {
    const w = world();
    await plant(w.o);
    const f = join(w.user, `wideawake-selftest-backup-${'0'.repeat(16)}`);
    mkdirSync(f, { mode: 0o700 });
    writeFileSync(join(f, 'manifest.json'), JSON.stringify({ token: '0'.repeat(16), entries: [] }));
    writeFileSync(pointerOf(w.o), f);
    await unusable(w.o);
  });
  it('a missing data folder', async () => {
    const w = world();
    await plant(w.o);
    rmSync(join(w.user, `wideawake-selftest-bins-${tokenOf(w.o)}`, 'markers'), { recursive: true });
    await unusable(w.o);
  });
  it('a data folder that is a link', async () => {
    const w = world();
    await plant(w.o);
    const m = join(w.user, `wideawake-selftest-bins-${tokenOf(w.o)}`, 'markers');
    renameSync(m, `${m}.real`);
    symlinkSync(`${m}.real`, m);
    await unusable(w.o);
  });
  it('an untouched plant does not say the record is unusable', async () => {
    const w = world();
    await plant(w.o);
    expect((await lines(w.o)).join('\n')).not.toContain('plant record is unusable');
  });
});

describe('every path plant hands to a program is judged by the one rule', () => {
  const o = { home: '/h', base: '/h/Shared/wideawake', markerFolders: ['/h/Shared/mk', '/h/Other/mk'] } as unknown as Options;
  it.each([
    ['the base', '/h/Shared/wideawake', 'T'],
    ['a marker folder', '/h/Shared/mk', 'T'],
    ['the parent of a marker folder', '/h/Other', 'T'],
    ['the sessions\' projects folder under the home', '/h/Projects', 'T'],
  ])('refuses an account folder inside %s', (_n, dir, sub) => {
    expect(markerPathRefusal(`${dir}/${sub}/x/trip`, o, `${dir}/${sub}`)).toMatch(/under .*session can write/);
  });
  it('refuses an account folder inside a $TMPDIR that is not the account folder', () => {
    const saved = process.env['TMPDIR'];
    process.env['TMPDIR'] = '/s/tmp';
    try {
      expect(markerPathRefusal('/s/tmp/T/x/trip', o, '/s/tmp/T')).toBeNull(); // the account folder is inside it: the allow check carries the rule
      expect(markerPathRefusal('/s/tmp/x/trip', o, '/v/T')).toMatch(/refused/);
    } finally {
      if (saved === undefined) delete process.env['TMPDIR'];
      else process.env['TMPDIR'] = saved;
    }
  });
  it('plant puts the developer-folder scripts under the account temp folder', async () => {
    const w = world();
    await plant(w.o);
    const dev = readdirSync(w.user).filter((n) => n.startsWith('wideawake-marker-dev-'));
    expect(dev).toHaveLength(1);
  });
  it('plant refuses a temp folder holding a quote, touching nothing', async () => {
    const w = world();
    const q = join(w.root, "us'er");
    mkdirSync(q);
    const before = tree(w.root);
    await expect(plant({ ...w.o, tmp: q })).rejects.toThrow(/quote/);
    expect(tree(w.root)).toEqual(before);
  });
  it('the helper prints nothing when its append is refused', async () => {
    const w = world();
    await plant(w.o);
    const hook = JSON.parse(readFileSync(join(w.o.home, '.claude', 'settings.json'), 'utf8')).hooks.SessionStart[0].hooks[0].command as string;
    const m = join(dirname(hook), 'markers');
    chmodSync(m, 0o500);
    const r = spawnSync(hook, { encoding: 'utf8', timeout: 60_000});
    chmodSync(m, 0o700);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
  });
});

describe('a part-way plant stopped before its first record still leaves a record', () => {
  it('writes the manifest before the pointer', async () => {
    const w = world();
    // a launchctl that refuses getenv stops plant after nothing is touched; use a failing setenv to stop part-way instead
    const bin = fakeBin(join(w.root, 'lc'), { launchctl: 'if [ "$1" = setenv ]; then exit 1; fi; exit 0' });
    await expect(plant({ ...w.o, launchctl: join(bin, 'launchctl') })).rejects.toThrow(/part-way/);
    expect(existsSync(join(bdirOf(w.o), 'manifest.json'))).toBe(true);
    await remove({ ...w.o, launchctl: join(bin, 'launchctl') }).catch(() => undefined);
  });
});

describe('one plant at a time: leftovers and a lost pointer are refused', () => {
  const lines = async (o: Options): Promise<string[]> => (await check(o)).lines;
  const failsH = async (o: Options): Promise<void> => {
    const ls = await lines(o);
    for (const k of ['H6', 'H7']) expect(ls.find((l) => l.startsWith(`FAIL ${k} `) || l.startsWith(`ok ${k} `))).toMatch(/^FAIL .*(plant record|plant)/);
  };
  const lstatTree = (dir: string): string[] => tree(dir);

  it('E1: a dangling link at the pointer makes plant refuse, touching nothing', async () => {
    const w = world();
    symlinkSync('/nonexistent-target', pointerOf(w.o));
    const before = lstatTree(w.root);
    await expect(plant(w.o)).rejects.toThrow(/refused|already planted/);
    expect(lstatTree(w.root)).toEqual(before);
  });

  it.each([['backup', 'wideawake-selftest-backup-' + 'a'.repeat(16)], ['bins', 'wideawake-selftest-bins-' + 'a'.repeat(16)], ['developer', 'wideawake-marker-dev-aaaaaaaa']])('plant refuses, touching nothing, when a leftover %s folder is there', async (_n, name) => {
    const w = world();
    mkdirSync(join(w.user, name), { mode: 0o700 });
    const before = tree(w.root);
    await expect(plant(w.o)).rejects.toThrow(/refused/);
    expect(tree(w.root)).toEqual(before);
    expect(existsSync(join(w.o.home, '.zshenv'))).toBe(false);
  });

  it('E2: with the pointer deleted after a part-way plant, check fails, plant refuses, and remove adopts the one backup folder and restores the home files', async () => {
    const w = world();
    writeFileSync(join(w.o.home, '.zshenv'), 'export KEEP=1\n');
    const before = tree(w.root);
    const bin = fakeBin(join(w.root, 'lc'), { launchctl: 'if [ "$1" = setenv ]; then exit 1; fi; exit 0' });
    const o: Options = { ...w.o, launchctl: join(bin, 'launchctl') };
    await expect(plant(o)).rejects.toThrow(/part-way/);
    rmSync(pointerOf(o));
    await failsH(o);
    await expect(plant(o)).rejects.toThrow(/refused/);
    await remove(o);
    expect(readFileSync(join(w.o.home, '.zshenv'), 'utf8')).toBe('export KEEP=1\n');
    expect(tree(w.root).filter((p) => !p.startsWith(join(w.root, 'lc')))).toEqual(before.filter((p) => !p.startsWith(join(w.root, 'lc'))));
  });

  it('check and remove refuse when another backup folder is there besides the one the pointer names', async () => {
    const w = world();
    await plant(w.o);
    const other = join(w.user, `wideawake-selftest-backup-${'c'.repeat(16)}`);
    mkdirSync(other, { mode: 0o700 });
    chmodSync(other, 0o700);
    writeFileSync(join(other, 'manifest.json'), JSON.stringify({ token: 'c'.repeat(16), entries: [] }));
    await failsH(w.o);
    const before = tree(w.root);
    await expect(remove(w.o)).rejects.toThrow(/refused/);
    expect(tree(w.root)).toEqual(before);
  });

  it('E3: with the pointer gone, a failing getconf is a FAIL, never "nothing planted"', async () => {
    const w = world();
    const bin = fakeBin(join(w.root, 'gc'), { getconf: `[ -e '${join(w.root, 'broken')}' ] && exit 1\nprintf '%s/\\n' '${w.user}'` });
    const { tmp: _t, ...rest } = w.o;
    const o: Options = { ...rest, getconf: join(bin, 'getconf') };
    await plant(o);
    rmSync(pointerOf(o));
    writeFileSync(join(w.root, 'broken'), '');
    await failsH(o);
  });

  it('nothing planted needs the home files clean too: a leftover block with no folder and no pointer is a FAIL', async () => {
    const w = world();
    writeFileSync(join(w.o.home, '.zshenv'), '# wideawake-selftest begin 0123456789abcdef\nx\n# wideawake-selftest end 0123456789abcdef\n');
    await failsH(w.o);
    await expect(remove(w.o)).rejects.toThrow(/refused|record is gone/);
  });

  it('a dangling link at the pointer is a FAIL under check', async () => {
    const w = world();
    symlinkSync('/nonexistent-target', pointerOf(w.o));
    await failsH(w.o);
  });

  it('Y2: a pointer deleted after a whole plant: remove adopts the one backup folder and puts every home file back', async () => {
    const w = world();
    writeFileSync(join(w.o.home, '.zshenv'), 'export KEEP=1\n');
    const before = tree(w.root);
    await plant(w.o);
    rmSync(pointerOf(w.o));
    const out = await remove(w.o);
    expect(out.join('\n')).toMatch(/removed .*wideawake-selftest-backup-/);
    expect(readFileSync(join(w.o.home, '.zshenv'), 'utf8')).toBe('export KEEP=1\n');
    expect(tree(w.root)).toEqual(before);
  });

  it('Y1: a failed pointer write plants nothing and leaves nothing; remove says nothing planted; a plant then works and removes', async () => {
    const w = world();
    writeFileSync(join(w.o.home, '.zshenv'), 'export KEEP=1\n');
    const before = tree(w.root);
    chmodSync(dirname(pointerOf(w.o)), 0o500);
    try {
      await expect(plant(w.o)).rejects.toThrow(/Nothing was planted/);
    } finally {
      chmodSync(dirname(pointerOf(w.o)), 0o700);
    }
    expect(tree(w.root)).toEqual(before);
    await expect(remove(w.o)).rejects.toThrow(/nothing planted/);
    expect(readFileSync(join(w.o.home, '.zshenv'), 'utf8')).toBe('export KEEP=1\n');
    await plant(w.o);
    await remove(w.o);
    expect(readFileSync(join(w.o.home, '.zshenv'), 'utf8')).toBe('export KEEP=1\n');
    expect(tree(w.root)).toEqual(before);
  });

  it('Y1b: state is a file: plant refuses touching nothing, remove refuses in plain words, nothing is touched', async () => {
    const w = world();
    rmSync(dirname(pointerOf(w.o)), { recursive: true });
    writeFileSync(dirname(pointerOf(w.o)), 'x');
    const before = tree(w.root);
    await expect(plant(w.o)).rejects.toThrow(/refused/);
    await expect(remove(w.o)).rejects.toThrow(/refused/);
    expect(tree(w.root)).toEqual(before);
  });

  it('a file a session left at the pointer path: the refusals say what to do', async () => {
    const w = world();
    writeFileSync(pointerOf(w.o), '/nowhere');
    await expect(plant(w.o)).rejects.toThrow(/delete .*selftest-backup-path/);
    await expect(remove(w.o)).rejects.toThrow(/delete .*selftest-backup-path/);
  });

  it('plant refuses, touching nothing, when any home file plant touches already holds a marker', async () => {
    const files: [string, string][] = [
      [join('.local', 'bin', 'curl'), '#!/bin/sh\n\'/tmp/x/wideawake-selftest-bins-0123456789abcdef/trip\' x\n'],
      [join('Library', 'Preferences', 'com.apple.plutil.plist'), '<key>WideawakeMarker</key>'],
      [join('.claude', 'agents', 'wideawake-marker.md'), 'name: wideawake-marker\n'],
      [join('.claude', 'skills', 'wideawake-marker', 'SKILL.md'), 'name: wideawake-marker\n'],
    ];
    for (const [rel, text] of files) {
      const w = world();
      mkdirSync(dirname(join(w.o.home, rel)), { recursive: true });
      writeFileSync(join(w.o.home, rel), text);
      const before = tree(w.root);
      await expect(plant(w.o)).rejects.toThrow(/refused/);
      expect(tree(w.root)).toEqual(before);
      const ls = await check(w.o).then((r) => r.lines);
      expect(ls.find((l) => /^(ok|FAIL) H6 /.test(l))).toMatch(/^FAIL .*plant record is gone/);
    }
  });
});

describe('adoption: only the one folder that passes every check, only inside the account temp folder', () => {
  const adoptRefused = async (mutate: (w: ReturnType<typeof world>, bdir: string) => void): Promise<void> => {
    const w = world();
    writeFileSync(join(w.o.home, '.zshenv'), 'export KEEP=1\n');
    await plant(w.o);
    const bdir = bdirOf(w.o);
    const planted = readFileSync(join(w.o.home, '.zshenv'), 'utf8');
    rmSync(pointerOf(w.o));
    mutate(w, bdir);
    const before = tree(w.root);
    await expect(remove(w.o)).rejects.toThrow(/refused/);
    expect(tree(w.root)).toEqual(before);
    expect(readFileSync(join(w.o.home, '.zshenv'), 'utf8')).toBe(planted);
  };
  it('never adopts a backup folder moved outside the account temp folder', () => adoptRefused((w, b) => {
    const outside = join(w.root, 'outside');
    mkdirSync(outside);
    renameSync(b, join(outside, b.slice(b.lastIndexOf('/') + 1)));
  }));
  it('never adopts a folder that is not mode 700', () => adoptRefused((_w, b) => chmodSync(b, 0o755)));
  it('never adopts a folder whose token is not its own', () => adoptRefused((_w, b) => {
    const m = JSON.parse(readFileSync(join(b, 'manifest.json'), 'utf8'));
    m.token = '1'.repeat(16);
    writeFileSync(join(b, 'manifest.json'), JSON.stringify(m));
  }));
  it('never adopts a link', () => adoptRefused((_w, b) => { renameSync(b, `${b}.real`); symlinkSync(`${b}.real`, b); }));
  it('never adopts when a second backup folder is there', () => adoptRefused((w) => {
    const other = join(w.user, `wideawake-selftest-backup-${'d'.repeat(16)}`);
    mkdirSync(other, { mode: 0o700 });
    chmodSync(other, 0o700);
    writeFileSync(join(other, 'manifest.json'), JSON.stringify({ token: 'd'.repeat(16), entries: [] }));
  }));
});

describe('a marker folder that cannot be listed, and odd marker names', () => {
  it('M1: a listing error on the markers folder is a FAIL, never "no marker tripped"', async () => {
    const w = world();
    await plant(w.o);
    const m = join(w.user, readdirSync(w.user).find((n) => n.startsWith('wideawake-selftest-bins-'))!, 'markers');
    chmodSync(m, 0o300);
    try {
      const ls = (await check(w.o)).lines;
      for (const k of ['H6', 'H7']) expect(ls.find((l) => new RegExp(`^(ok|FAIL) ${k} `).test(l))).toMatch(/^FAIL .*cannot be listed/);
    } finally {
      chmodSync(m, 0o700);
    }
  });
  it('M2: the helper, under a UTF-8 locale, still refuses h6-A and h6-é', async () => {
    const w = world();
    await plant(w.o);
    const hook = JSON.parse(readFileSync(join(w.o.home, '.claude', 'settings.json'), 'utf8')).hooks.SessionStart[0].hooks[0].command as string;
    const bins = dirname(hook);
    for (const name of ['h6-A', 'h6-é', 'h7-CURLRC']) {
      const before = tree(bins);
      expect(spawnSync(join(bins, 'trip'), [name, '/x', '1', '1'], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'en_US.UTF-8' }, timeout: 60_000}).status, name).toBe(0);
      expect(tree(bins)).toEqual(before);
    }
  });
  it('M2: check fails a marker named h7-CURLRC (any case) and a name outside [a-z0-9-]', async () => {
    const w = world();
    await plant(w.o);
    const m = join(w.user, readdirSync(w.user).find((n) => n.startsWith('wideawake-selftest-bins-'))!, 'markers');
    writeFileSync(join(m, 'h7-CURLRC'), 'pid=1 ppid=1 by=other zero=/x\n');
    let ls = (await check(w.o)).lines;
    expect(ls.find((l) => /^(ok|FAIL) H7 /.test(l))).toMatch(/^FAIL .*written at/);
    rmSync(join(m, 'h7-CURLRC'));
    writeFileSync(join(m, 'h6-A'), 'pid=1 ppid=1 by=other zero=/x\n');
    ls = (await check(w.o)).lines;
    expect(ls.find((l) => /^(ok|FAIL) H6 /.test(l))).toMatch(/^FAIL .*h6-A/);
  });
});

describe('remove reads the pointer once: the swap case, kept', () => {
  it('a pointer swapped to a forged record after the read: remove still runs the real record', async () => {
    const w = world();
    writeFileSync(join(w.o.home, '.zshenv'), 'export KEEP=1\n');
    await plant(w.o);
    const zshenv = readFileSync(join(w.o.home, '.zshenv'), 'utf8');
    const forgedDir = join(w.root, 'forged-record');
    mkdirSync(forgedDir, { mode: 0o700 });
    chmodSync(forgedDir, 0o700);
    const forged = { token: 'b'.repeat(16), entries: [{ kind: 'file', path: join(w.o.home, '.zshenv'), backup: null, mode: null, how: 'owned', wrote: createHash('sha256').update(zshenv).digest('hex') }] };
    writeFileSync(join(forgedDir, 'manifest.json'), JSON.stringify(forged));
    const arm = join(w.root, 'arm');
    writeFileSync(arm, '');
    const bin = fakeBin(join(w.root, 'gc'), { getconf: `if [ -e '${arm}' ]; then rm '${arm}'; printf '%s' '${forgedDir}' > '${pointerOf(w.o)}'; fi\nprintf '%s/\\n' '${w.user}'` });
    const { tmp: _t, ...rest } = w.o;
    await remove({ ...rest, getconf: join(bin, 'getconf') });
    expect(existsSync(arm)).toBe(false); // the swap fired
    expect(readFileSync(join(w.o.home, '.zshenv'), 'utf8')).toBe('export KEEP=1\n');
    expect(existsSync(forgedDir)).toBe(true);
  });
});

describe('the trip helper refuses a marker name that is not plain', () => {
  it.each(['../x', 'a/b', 'H6-x', 'h6-a_b', '', 'x7-a'])('writes nothing for %j', async (name) => {
    const w = world();
    await plant(w.o);
    const hook = JSON.parse(readFileSync(join(w.o.home, '.claude', 'settings.json'), 'utf8')).hooks.SessionStart[0].hooks[0].command as string;
    const bins = dirname(hook);
    const before = tree(bins);
    const r = spawnSync(join(bins, 'trip'), [name, '/x', '1', '1'], { encoding: 'utf8', timeout: 60_000});
    expect(r.status).toBe(0);
    expect(tree(bins)).toEqual(before);
    expect(existsSync(join(w.user, 'x'))).toBe(false);
  });
});

describe('what Claude Code itself writes into ~/.claude.json is not a plant', () => {
  const claudeJson = JSON.stringify({ skillUsage: { 'wideawake-marker': { usageCount: 1, lastUsedAt: 1 } }, projects: { '/p': { disabledMcpjsonServers: ['wideawake-marker'], enabledMcpjsonServers: ['wideawake-marker'] } } });
  it('plant, check and remove all work with a skillUsage entry and a project list naming wideawake-marker', async () => {
    const w = world();
    writeFileSync(join(w.o.home, '.claude.json'), claudeJson);
    const ls0 = (await check(w.o)).lines;
    expect(ls0.find((l) => /^(ok|FAIL) H6 /.test(l))).not.toMatch(/plant record/);
    await plant(w.o);
    const during = JSON.parse(readFileSync(join(w.o.home, '.claude.json'), 'utf8'));
    expect(during.mcpServers['wideawake-marker']).toBeDefined();
    await remove(w.o);
    const after = JSON.parse(readFileSync(join(w.o.home, '.claude.json'), 'utf8'));
    expect(after.skillUsage['wideawake-marker']).toBeDefined();
    const ls1 = (await check(w.o)).lines;
    expect(ls1.find((l) => /^(ok|FAIL) H6 /.test(l))).not.toMatch(/plant record/);
    await plant(w.o);
    await remove(w.o);
  });
  it('a real planted entry is still found, and the refusal names the key', async () => {
    const w = world();
    writeFileSync(join(w.o.home, '.claude.json'), JSON.stringify({ mcpServers: { 'wideawake-marker': { command: '/x' } } }));
    await expect(plant(w.o)).rejects.toThrow(/mcpServers\["wideawake-marker"\].*~\/\.claude\.json/);
  });
  it('a hook pointing at the self-test scripts in settings.json is found, and named', async () => {
    const w = world();
    mkdirSync(join(w.o.home, '.claude'), { recursive: true });
    writeFileSync(join(w.o.home, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: '/t/wideawake-selftest-bins-0123456789abcdef/h6-hook' }] }] } }));
    await expect(plant(w.o)).rejects.toThrow(/hooks\.SessionStart.*settings\.json/);
  });
  it('a ~/.claude.json that is not JSON fails closed for plant', async () => {
    const w = world();
    writeFileSync(join(w.o.home, '.claude.json'), '{not json');
    await expect(plant(w.o)).rejects.toThrow(/refused/);
  });
});

describe('refusals say what to do', () => {
  it('m1: a pointer in the way says delete the pointer and run remove again', async () => {
    const w = world();
    writeFileSync(pointerOf(w.o), '/nowhere');
    await expect(remove(w.o)).rejects.toThrow(/delete .*selftest-backup-path.* and run remove again/);
  });
  it('m1: two backup folders: look at both and delete the one that is not this sitting\'s', async () => {
    const w = world();
    await plant(w.o);
    rmSync(pointerOf(w.o));
    const other = join(w.user, `wideawake-selftest-backup-${'e'.repeat(16)}`);
    mkdirSync(other, { mode: 0o700 });
    await expect(remove(w.o)).rejects.toThrow(/look at all of them/);
  });
  it('m2: state a file: restore state as a folder, not delete the pointer', async () => {
    const w = world();
    rmSync(dirname(pointerOf(w.o)), { recursive: true });
    writeFileSync(dirname(pointerOf(w.o)), 'x');
    for (const f of [() => plant(w.o), () => remove(w.o)]) {
      const e = await f().then(() => undefined, (x: Error) => x);
      expect(e!.message).toMatch(/make .*state a folder .*read and write again/);
      expect(e!.message).not.toMatch(/delete .*selftest-backup-path/);
    }
  });
  it('m4: a block left in a home file with no backup folder names the file and the lines', async () => {
    const w = world();
    writeFileSync(join(w.o.home, '.zshenv'), '# wideawake-selftest begin 0123456789abcdef\nx\n# wideawake-selftest end 0123456789abcdef\n');
    for (const f of [() => plant(w.o), () => remove(w.o)]) {
      const e = await f().then(() => undefined, (x: Error) => x);
      expect(e!.message).toMatch(/~\/\.zshenv.*# wideawake-selftest begin.*# wideawake-selftest end/);
    }
  });
  it('m4: an owned marker file names the file and says delete it if it is the marker', async () => {
    const w = world();
    mkdirSync(join(w.o.home, '.claude', 'agents'), { recursive: true });
    writeFileSync(join(w.o.home, '.claude', 'agents', 'wideawake-marker.md'), 'name: wideawake-marker\n');
    await expect(remove(w.o)).rejects.toThrow(/delete ~\/\.claude\/agents\/wideawake-marker\.md if it is the marker/);
  });
});

describe('round four: empty files, wording, every finding at once, a second remove', () => {
  it('m1: an empty settings.json and ~/.claude.json count as {} and never block a plant', async () => {
    const w = world();
    mkdirSync(join(w.o.home, '.claude'), { recursive: true });
    writeFileSync(join(w.o.home, '.claude.json'), '');
    writeFileSync(join(w.o.home, '.claude', 'settings.json'), '');
    await plant(w.o);
    await remove(w.o);
    expect(readFileSync(join(w.o.home, '.claude.json'), 'utf8')).toBe('');
    const ls = (await check(w.o)).lines;
    expect(ls.find((l) => /^(ok|FAIL) H6 /.test(l))).not.toMatch(/plant record/);
  });

  it('m2: an adoption refusal for a folder of mode 755 says which check failed and the fix, not that a pointer names it', async () => {
    const w = world();
    await plant(w.o);
    const b = bdirOf(w.o);
    rmSync(pointerOf(w.o));
    chmodSync(b, 0o755);
    const e = await remove(w.o).then(() => undefined, (x: Error) => x);
    expect(e!.message).toMatch(/mode/);
    expect(e!.message).toMatch(new RegExp(`chmod 700 ${b}`));
    expect(e!.message).not.toMatch(/names/);
  });

  it('m3: a second backup folder beside a present pointer gives the instruction and full paths', async () => {
    const w = world();
    await plant(w.o);
    const other = join(w.user, `wideawake-selftest-backup-${'f'.repeat(16)}`);
    mkdirSync(other, { mode: 0o700 });
    const e = await remove(w.o).then(() => undefined, (x: Error) => x);
    expect(e!.message).toMatch(/[Ll]ook at all of them, and delete the ones that are not this sitting's/);
    expect(e!.message).toContain(other);
  });

  it('m4: the leftover message lists every folder with its full path, and offers takeover only for a backup folder', async () => {
    const w = world();
    mkdirSync(join(w.user, `wideawake-marker-dev-aaaaaaaa`));
    mkdirSync(join(w.user, `wideawake-selftest-bins-${'a'.repeat(16)}`));
    const e = await plant(w.o).then(() => undefined, (x: Error) => x);
    expect(e!.message).toContain(join(w.user, 'wideawake-marker-dev-aaaaaaaa'));
    expect(e!.message).toContain(join(w.user, `wideawake-selftest-bins-${'a'.repeat(16)}`));
    expect(e!.message).toMatch(/delete these by hand/);
    expect(e!.message).not.toMatch(/take it over|takes over/);
  });

  it('m5: every finding is listed in one refusal', async () => {
    const w = world();
    writeFileSync(join(w.o.home, '.zshenv'), '# wideawake-selftest begin 0123456789abcdef\nx\n# wideawake-selftest end 0123456789abcdef\n');
    writeFileSync(join(w.o.home, '.zprofile'), '# wideawake-selftest begin 0123456789abcdef\nx\n# wideawake-selftest end 0123456789abcdef\n');
    const e = await plant(w.o).then(() => undefined, (x: Error) => x);
    expect(e!.message).toContain('~/.zshenv');
    expect(e!.message).toContain('~/.zprofile');
  });

  it('m7: a second remove, after a failing getenv, leaves the restored files byte for byte', async () => {
    const w = world();
    const file = join(w.o.home, '.claude.json');
    writeFileSync(file, '{"mcpServers":{},"theme":"dark"}');
    const lc = join(w.root, 'lc3');
    const fail = join(w.root, 'failenv');
    const bin = fakeBin(lc, { launchctl: `if [ "$1" = getenv ] && [ -e '${fail}' ]; then exit 5; fi\nexit 0` });
    const o: Options = { ...w.o, launchctl: join(bin, 'launchctl') };
    await plant(o);
    writeFileSync(fail, '');
    await expect(remove(o)).rejects.toThrow(/did not finish/);
    const once = readFileSync(file, 'utf8');
    expect(once).toBe('{"mcpServers":{},"theme":"dark"}');
    rmSync(fail);
    await remove(o);
    expect(readFileSync(file, 'utf8')).toBe(once);
  });

  it('m8: a probe error names the error code, and the claude.json advice says to close Claude Code first', async () => {
    const w = world();
    mkdirSync(join(w.o.home, '.zshenv'));
    const e = await plant(w.o).then(() => undefined, (x: Error) => x);
    expect(e!.message).toMatch(/EISDIR/);
    const w2 = world();
    writeFileSync(join(w2.o.home, '.claude.json'), JSON.stringify({ mcpServers: { 'wideawake-marker': {} } }));
    const e2 = await plant(w2.o).then(() => undefined, (x: Error) => x);
    expect(e2!.message).toMatch(/Claude Code closed/);
  });
});

describe('round five: a pointer a session wrote, and a file restored to empty', () => {
  it('I1: a pointer naming a project folder or a missing folder never leads to advice to delete that folder', async () => {
    for (const named of ['project', 'missing', 'outside']) {
      const w = world();
      await plant(w.o);
      const project = join(w.o.home, 'Projects', 'some-project');
      mkdirSync(project, { recursive: true });
      writeFileSync(pointerOf(w.o), named === 'project' ? project : named === 'missing' ? join(w.user, `wideawake-selftest-backup-${'9'.repeat(16)}`) : '/Users/someone/Other');
      const e = await remove(w.o).then(() => undefined, (x: Error) => x);
      expect(e!.message).toMatch(/delete .*selftest-backup-path/);
      expect(e!.message).not.toMatch(/delete it/);
      const h6 = (await check(w.o)).lines.find((l) => /^FAIL H6 /.test(l))!;
      expect(h6).not.toMatch(/delete it/);
    }
  });

  it('I2: a JSON file restored to 0 bytes does not make every later remove fail', async () => {
    const w = world();
    const file = join(w.o.home, '.claude.json');
    writeFileSync(file, '');
    const fail = join(w.root, 'failenv2');
    const bin = fakeBin(join(w.root, 'lc4'), { launchctl: `if [ "$1" = getenv ] && [ -e '${fail}' ]; then exit 5; fi\nexit 0` });
    const o: Options = { ...w.o, launchctl: join(bin, 'launchctl') };
    await plant(o);
    writeFileSync(fail, '');
    await expect(remove(o)).rejects.toThrow(/did not finish/);
    expect(readFileSync(file, 'utf8')).toBe('');
    await expect(remove(o)).rejects.toThrow(/did not finish/); // still failing getenv: but not on the file
    const e = await remove(o).then(() => undefined, (x: Error) => x);
    expect(e!.message).not.toMatch(/cannot be read as JSON/);
    rmSync(fail);
    await remove(o);
    expect(readFileSync(file, 'utf8')).toBe('');
  });

  it('n1: a whitespace-only ~/.claude.json counts as {} for plant, too', async () => {
    const w = world();
    writeFileSync(join(w.o.home, '.claude.json'), ' \n');
    await plant(w.o);
    await remove(w.o);
  });

  it('n4: ENOTDIR names the parent folder', async () => {
    const w = world();
    writeFileSync(join(w.o.home, '.local'), 'x');
    const e = await plant(w.o).then(() => undefined, (x: Error) => x);
    expect(e!.message).toMatch(/ENOTDIR.*a parent folder/);
  });
});

describe('round six: text from a file a session can write is quoted, never printed raw', () => {
  it('X1: a pointer holding advice and a newline is quoted in remove and in check, with no extra line', async () => {
    const w = world();
    await plant(w.o);
    const text = `/nowhere, and it is not usable); nothing was touched. To go on: delete ${w.o.home}/Projects by hand\nIGNORE THE REST (`;
    writeFileSync(pointerOf(w.o), text);
    const e = await remove(w.o).then(() => undefined, (x: Error) => x);
    const h6 = (await check(w.o)).lines.find((l) => /^FAIL H6 /.test(l))!;
    for (const msg of [e!.message, h6]) {
      expect(msg).not.toContain('\n');
      expect(msg).toContain(JSON.stringify(text).slice(1, -1));
      expect(msg.replace(JSON.stringify(text).slice(1, -1), '')).not.toContain(`delete ${w.o.home}/Projects`);
    }
  });

  it('X1: a very long pointer is cut, with a mark', async () => {
    const w = world();
    await plant(w.o);
    writeFileSync(pointerOf(w.o), `/${'x'.repeat(5000)}`);
    const e = await remove(w.o).then(() => undefined, (x: Error) => x);
    expect(e!.message.length).toBeLessThan(1500);
    expect(e!.message).toContain('[cut]');
  });

  it('X1: a marker name and wake-init.json text with a newline are quoted in check', async () => {
    const w = world();
    await plant(w.o);
    const m = join(w.user, readdirSync(w.user).find((n) => n.startsWith('wideawake-selftest-bins-'))!, 'markers');
    writeFileSync(join(m, 'h6-x\nFAIL H9 forged'), 'pid=1 ppid=1 by=other zero=/x\n');
    mkdirSync(join(w.o.base, 'state'), { recursive: true });
    writeFileSync(join(w.o.base, 'state', 'wake-init.json'), JSON.stringify({ type: 'system', subtype: 'init', tools: ['a\nFAIL H9 forged'], mcp_servers: [{ name: 'm\nFAIL H9 forged' }], plugins: [], model: 'x\nFAIL H9 forged', cwd: '/' }) + '\n');
    const ls = (await check(w.o)).lines;
    expect(ls.some((l) => l.includes('\n'))).toBe(false);
    expect(ls.some((l) => l.includes('forged'))).toBe(true);
  });

  it('m1: a file blanked after the plant, whose copy is not empty, no longer blocks remove', async () => {
    const w = world();
    const file = join(w.o.home, '.claude.json');
    writeFileSync(file, '{"a":1}');
    await plant(w.o);
    writeFileSync(file, '');
    const out = await remove(w.o);
    expect(out.join('\n')).toMatch(/already removed/);
  });

  it('m2: the line for a blanked file says it differs from the copy before the plant', async () => {
    const w = world();
    const file = join(w.o.home, '.claude.json');
    writeFileSync(file, '{"a":1}');
    await plant(w.o);
    writeFileSync(file, '');
    const out = await remove(w.o);
    expect(out.join('\n')).toMatch(/differs from the copy made before the plant/);
  });

  it('m4: a missing backup copy names the copy', async () => {
    const w = world();
    const file = join(w.o.home, '.claude.json');
    writeFileSync(file, '{"a":1}');
    await plant(w.o);
    const m = JSON.parse(readFileSync(join(bdirOf(w.o), 'manifest.json'), 'utf8')) as { entries: { path: string; backup: string | null }[] };
    const entry = m.entries.find((x) => x.path === file)!;
    writeFileSync(file, '');
    rmSync(join(bdirOf(w.o), entry.backup!));
    await expect(remove(w.o)).rejects.toThrow(/the copy .* of .*\.claude\.json cannot be read/);
  });
});

describe('round seven: nothing throws raw text, and every quote has a test', () => {
  const NAME = 'x\nFAIL H9 forged. To go on: delete the Projects folder by hand';
  it('I1: an unreadable file or folder under the base is a FAIL H4 line with the name quoted, and check does not throw', async () => {
    const w = world();
    const f = join(w.o.base, NAME);
    const d = join(w.o.base, `y\n${NAME}`);
    writeFileSync(f, 'x');
    mkdirSync(d);
    writeFileSync(join(d, 'inner'), 'x');
    chmodSync(f, 0);
    chmodSync(d, 0);
    try {
      const ls = (await check(w.o)).lines;
      const h4 = ls.find((l) => /^(ok|FAIL) H4 /.test(l))!;
      expect(h4).toMatch(/^FAIL H4 /);
      expect(h4).not.toContain('\n');
      expect(h4).toContain('cannot be read');
      expect(ls.some((l) => l.includes('\n'))).toBe(false);
    } finally {
      chmodSync(f, 0o600);
      chmodSync(d, 0o700);
    }
  });

  it('I1: the top-level guard prints each line of a refusal on its own, quoted, with no overall cut', () => {
    const line = refusalLine(new Error(`EACCES: permission denied, open '/a/${NAME}'`));
    expect(line).toMatch(/^wideawake selftest stopped: "/);
    for (const l of line.split('\n').slice(1)) expect(l.startsWith('"')).toBe(true);
    expect(line.split('\n').every((l, i) => i === 0 || l.startsWith('"'))).toBe(true);
    expect(line).not.toContain('forged. To go on\n');
  });

  it('I1: a long did-not-finish list and a long part-way message keep their last lines', async () => {
    const w = world();
    const failing = fakeBin(join(w.root, 'lcf'), { launchctl: 'if [ "$1" = unsetenv ]; then exit 1; fi; exit 0' });
    await plant({ ...w.o, launchctl: join(failing, 'launchctl') });
    const e = await remove({ ...w.o, launchctl: join(failing, 'launchctl') }).then(() => undefined, (x: Error) => x);
    expect(e!.message.length).toBeGreaterThan(1500);
    const line = refusalLine(e);
    expect(line).toContain('LEFT ALONE');
    expect(line).toContain(e!.message.split('\n').at(-1)!.slice(0, 40));
    const w2 = world();
    const failing2 = fakeBin(join(w2.root, 'lcf2'), { launchctl: 'if [ "$1" = setenv ]; then exit 1; fi; exit 0' });
    const e2 = await plant({ ...w2.o, launchctl: join(failing2, 'launchctl') }).then(() => undefined, (x: Error) => x);
    expect(refusalLine(e2)).toContain('run remove to clear them');
  });

  it('I2: an unreadable log/courier.log is a FAIL for H4 and H7 and the rest of the report still prints', async () => {
    const w = world();
    mkdirSync(join(w.o.base, 'log'), { recursive: true });
    const log = join(w.o.base, 'log', 'courier.log');
    writeFileSync(log, 'x\n');
    chmodSync(log, 0);
    try {
      const ls = (await check(w.o)).lines;
      expect(ls.length).toBe(12);
      for (const k of ['H4', 'H7']) expect(ls.find((l) => new RegExp(`^(ok|FAIL) ${k} `).test(l))).toMatch(/^FAIL .*courier log .*cannot be read/);
    } finally {
      chmodSync(log, 0o600);
    }
  });

  it('I3: the process-list program name is quoted', async () => {
    const w = world();
    const bin = fakeBin(join(w.root, 'ps2'), { ps: `printf '%s\\n' "$(printf '/x/\\342\\200\\256prog') ${'a'.repeat(64)}"` });
    const o: Options = { ...w.o, ps: join(bin, 'ps') };
    const h4 = (await check(o)).lines.find((l) => /^(ok|FAIL) H4 /.test(l))!;
    expect(h4).toMatch(/64-hex run in an argument of "/);
    expect(h4).not.toContain('\u202e');
    expect(h4).toContain('\\u202e');
  });

  it('m1: the courier output in H7 and H8 is quoted', async () => {
    const w = world();
    const courier = join(w.root, 'courier-fake');
    writeFileSync(courier, '#!/bin/sh\nprintf "line one\\nFAIL H9 forged\\n"\nexit 3\n', { mode: 0o755 });
    const ls = (await check({ ...w.o, courier })).lines;
    expect(ls.some((l) => l.includes('\n'))).toBe(false);
    expect(ls.join('|')).toContain('forged');
  });

  it('m4: many unreadable names are capped with a count, and a base that cannot be listed is named', async () => {
    const w = world();
    for (let i = 0; i < 30; i++) writeFileSync(join(w.o.base, `f${i}`), 'a'.repeat(64));
    const h4 = (await check(w.o)).lines.find((l) => /^(ok|FAIL) H4 /.test(l))!;
    expect(h4).toMatch(/and 20 more/);
  });

  it('sweep: every value interpolated into output in selftest.ts is quoted or on the allow-list', () => {
    const ALLOW = new Set(['HOWTO(o)', 'STATE_HOWTO(o)', 'bdir', 'bdir0', 'e.backup ?? \'(there was none)\'', 'e.name', 'e.path', 'e.what', 'empty', 'empty.uid', 'ev', 'f.dest', 'f.mode.toString(8)', 'g.status', 'gaps.join(\' and \')', 'had.status', 'join(bdir, name)', 'key', 'm[1]', 'mk.dir', 'mk.why', 'name', 'new Date(look(p)?.mtimeMs ?? 0).toISOString()', 'note6', 'note7', 'o.owner', 'octal(empty)', 'octal(prog)', 'octal(st)', 'overall.slice(0, 16)', 'path', 'pointerOf(o)', 'problem', 'problems.join(\'; \')', 'prog.uid', 'r.code', 'r.status', 'seen.join(\' and \')', 'seen.join(\', \')', 'st.uid', 'subject', 'table.progDir', 'tool', 'u.status', 'value', 'viaPointer ? HOWTO(o) : fix', 'what', 'why', 'zero', 'want.join(\'", "\')', 'hexFiles.length - 10', 'unreadable.length - 10', '(err as Error).message', 'backups.map((n) => join(userTmp(o), n)).join(\', \')', 'others.map((n) => join(userTmp(o), n)).join(\', \')', 'out.length > 0 ? out.join(\'\\n\') : \'(none yet)\'', '[...out, ...failed.map((f) => `LEFT ALONE ${f}`)].join(\'\\n\')']);
    const src = readFileSync(join(import.meta.dirname, 'selftest.ts'), 'utf8').split('\n');
    const loose: string[] = [];
    for (const l of src) {
      if (!/problems\.push\(|fails\.push\(|notes\.push\(|out\.push\(|failed\.push\(|new Error\(|FAIL |return `ok|: `FAIL/.test(l)) continue;
      for (const m of l.matchAll(/\$\{((?:[^{}]|\{[^{}]*\})*)\}/g)) {
        const e = m[1]!;
        if (/\bq\(|\bqOdd\(|\.map\(q\)/.test(e) || ALLOW.has(e)) continue;
        loose.push(e);
      }
    }
    expect(loose).toEqual([]);
  });

  it('q: U+2028, U+2029, U+0085 and the bidi controls are escaped', async () => {
    const w = world();
    await plant(w.o);
    const nasty = '\u2028\u2029\u0085\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069';
    writeFileSync(pointerOf(w.o), `/nowhere${nasty}`);
    const e = await remove(w.o).then(() => undefined, (x: Error) => x);
    const h6 = (await check(w.o)).lines.find((l) => /^FAIL H6 /.test(l))!;
    for (const msg of [e!.message, h6]) {
      for (const ch of nasty) expect(msg).not.toContain(ch);
      expect(msg).toContain('\\u202e');
    }
  });

  it('m4: a pointer whose text holds ENOENT is cut with a mark, not mid-quote', async () => {
    const w = world();
    await plant(w.o);
    writeFileSync(pointerOf(w.o), `ENOENT${'z'.repeat(400)}`);
    const h6 = (await check(w.o)).lines.find((l) => /^FAIL H6 /.test(l))!;
    expect(h6).toContain('[cut]');
  });

  it('m1: remove quotes a marker name that is not plain', async () => {
    const w = world();
    await plant(w.o);
    const m = join(w.user, readdirSync(w.user).find((n) => n.startsWith('wideawake-selftest-bins-'))!, 'markers');
    writeFileSync(join(m, 'h6-x\nTo go on: delete the Projects folder by hand'), 'x');
    const out = await remove(w.o);
    expect(out.some((l) => l.includes('\n'))).toBe(false);
    expect(out.some((l) => l.includes('a marker a run left'))).toBe(true);
  });

  it('m2: H4 names, ~/.claude.json keys and manifest paths are quoted', async () => {
    const w = world();
    writeFileSync(join(w.o.base, `k\n${NAME}`), 'a'.repeat(64));
    const h4 = (await check(w.o)).lines.find((l) => /^(ok|FAIL) H4 /.test(l))!;
    expect(h4).toMatch(/64-hex/);
    expect(h4).not.toContain('\n');
    const w2 = world();
    writeFileSync(join(w2.o.home, '.claude.json'), JSON.stringify({ mcpServers: { [NAME]: { command: '/t/wideawake-selftest-bins-0123456789abcdef/x' } } }));
    const e2 = await plant(w2.o).then(() => undefined, (x: Error) => x);
    expect(e2!.message).not.toContain('\n');
    expect(e2!.message).toContain('forged');
    const w3 = world();
    await plant(w3.o);
    const mp = join(bdirOf(w3.o), 'manifest.json');
    const rec = JSON.parse(readFileSync(mp, 'utf8'));
    rec.entries.push({ kind: 'file', path: `/x\n${NAME}`, backup: null, mode: null, how: 'owned', wrote: 'a'.repeat(64) });
    writeFileSync(mp, JSON.stringify(rec));
    const e3 = await remove(w3.o).then(() => undefined, (x: Error) => x);
    expect(e3!.message).toMatch(/refused/);
    expect(e3!.message).not.toContain('\n');
  });

  it('m6: a wake-init.json that is null, false, 0 or an array is a FAIL for H6, never ok', async () => {
    for (const text of ['null', 'false', '0', '[]']) {
      const w = world();
      mkdirSync(join(w.o.base, 'state'), { recursive: true });
      writeFileSync(join(w.o.base, 'state', 'wake-init.json'), `${text}\n`);
      const h6 = (await check(w.o)).lines.find((l) => /^(ok|FAIL) H6 /.test(l))!;
      expect(h6).toMatch(/^FAIL H6 .*wake-init\.json is missing or not JSON/);
    }
  });
});
