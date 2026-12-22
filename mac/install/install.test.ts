import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const here = import.meta.dirname;
const repo = join(here, '..', '..');
const INSTALLER = join(here, 'wideawake-install');
const ADAPTER = 'example-adapter';
const LABEL = 'local.wideawake';
const DEST = '/usr/local/libexec/wideawake';
const AGENTS = '/Library/LaunchAgents';

const TABLE_LINE = 'readonly ZSH=/bin/zsh ENV=/usr/bin/env SUDO=/usr/bin/sudo MKTEMP=/usr/bin/mktemp SHA=/sbin/sha256 CP=/bin/cp RM=/bin/rm MV=/bin/mv MKDIR=/bin/mkdir CHMOD=/bin/chmod CHOWN=/usr/sbin/chown LAUNCHCTL=/bin/launchctl SAFE_PATH=/usr/bin:/bin:/usr/sbin:/sbin';

// The six files, in the installer's table order: source under the checkout, destination, final mode.
const TABLE = [
  { src: 'mac/courier/courier', dest: `${DEST}/courier`, mode: 0o555 },
  { src: 'mac/courier/wake', dest: `${DEST}/wake`, mode: 0o555 },
  { src: 'mac/courier/empty-mcp.json', dest: `${DEST}/empty-mcp.json`, mode: 0o444 },
  { src: `adapters/${ADAPTER}/deploy/mac/settings`, dest: `${DEST}/settings`, mode: 0o444 },
  { src: `adapters/${ADAPTER}/deploy/mac/courier.plist`, dest: `${AGENTS}/${LABEL}.courier.plist`, mode: 0o644 },
  { src: `adapters/${ADAPTER}/deploy/mac/wake.plist`, dest: `${AGENTS}/${LABEL}.wake.plist`, mode: 0o644 },
];

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const modeOf = (p: string) => statSync(p).mode & 0o777;

/** Made-up bytes for each file, distinct, so a mix-up shows. */
function content(tag: string): Record<string, string> {
  return Object.fromEntries(TABLE.map((t) => [t.src, `${tag} ${t.src}\n`]));
}
const manifest = (files: Record<string, string>) => TABLE.map((t) => `${sha(files[t.src]!)}  ${t.dest}\n`).join('');
const overallOf = (files: Record<string, string>) => sha(manifest(files));

interface Sandbox { root: string; checkout: string; prefix: string; tmpdir: string; fakes: string; copy: string; log: string }

function sandbox(files: Record<string, string> = content('one')): Sandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'inst-')));
  const s: Sandbox = { root, checkout: join(root, 'checkout'), prefix: join(root, 'prefix'), tmpdir: join(root, 'tmp'), fakes: join(root, 'fakes'), copy: join(root, 'wideawake-install'), log: join(root, 'fake.log') };
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(s.checkout, rel, '..'), { recursive: true });
    writeFileSync(join(s.checkout, rel), text);
  }
  // The folders that exist on the real Mac already: closed, and on one disk. The installer makes libexec itself.
  for (const d of ['usr/local', 'Library/LaunchAgents']) { mkdirSync(join(s.prefix, d), { recursive: true }); chmodSync(join(s.prefix, d), 0o755); }
  mkdirSync(s.tmpdir);
  // Fakes for the programs that must never run here: any call is logged.
  mkdirSync(s.fakes);
  for (const name of ['sudo', 'chown', 'launchctl']) {
    const f = join(s.fakes, name);
    writeFileSync(f, `#!/bin/sh\nprintf '%s %s\\n' "${name}" "$*" >> '${s.log}'\nexit 0\n`);
    chmodSync(f, 0o755);
  }
  // A copy of the installer with the one program-table line given bare names, found on PATH (the fakes first).
  const lines = readFileSync(INSTALLER, 'utf8').split('\n');
  const at = lines.flatMap((l, i) => (l === TABLE_LINE ? [i] : []));
  if (at.length !== 1) throw new Error(`expected one program-table line, found ${at.length}`);
  lines[at[0]!] = `readonly ZSH=zsh ENV=env SUDO=sudo MKTEMP=mktemp SHA=sha256 CP=cp RM=rm MV=mv MKDIR=mkdir CHMOD=chmod CHOWN=chown LAUNCHCTL=launchctl SAFE_PATH=${s.fakes}:/usr/bin:/bin:/usr/sbin:/sbin`;
  const p = lines.flatMap((l, i) => (l === 'path=()' ? [i] : []));
  if (p.length !== 1) throw new Error('expected one path=() line');
  lines[p[0]!] = 'path=(${(s.:.)PATH})';
  writeFileSync(s.copy, lines.join('\n'));
  chmodSync(s.copy, 0o755);
  return s;
}

function run(s: Sandbox, args: string[], o: { script?: string } = {}) {
  const r = spawnSync('/usr/bin/env', ['-i', `PATH=${s.fakes}:/usr/bin:/bin:/usr/sbin:/sbin`, `TMPDIR=${s.tmpdir}`, `HOME=${s.root}`, '/bin/zsh', '-f', o.script ?? s.copy, ...args], { encoding: 'utf8', timeout: 60_000 });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}
const asIs = (s: Sandbox, extra: string[], ...rest: string[]) => run(s, ['--as-is', '--prefix', s.prefix, ...extra, s.checkout, ADAPTER, ...rest]);
const at = (s: Sandbox, real: string) => join(s.prefix, real);
const libexec = (s: Sandbox) => at(s, '/usr/local/libexec');
const nothingLeft = (s: Sandbox) => {
  expect(readdirSync(s.tmpdir), 'the admin temp dir').toEqual([]);
  expect(existsSync(at(s, DEST)), 'program folder').toBe(false);
  expect(readdirSync(at(s, AGENTS)), 'LaunchAgents').toEqual([]);
  expect(existsSync(libexec(s)) ? readdirSync(libexec(s)) : [], 'libexec').toEqual([]);
  expect(existsSync(s.log), 'a fake ran').toBe(false);
};

describe('--hash-only', () => {
  test('prints the six manifest lines and overall, equal to a Node computation of the same files', () => {
    const files = content('one');
    const s = sandbox(files);
    const r = run(s, ['--hash-only', s.checkout, ADAPTER]);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toBe(`${manifest(files)}overall ${overallOf(files)}\n`);
    expect(r.out.split('\n').filter((l) => /^[0-9a-f]{64} {2}\//.test(l))).toHaveLength(6);
    expect(readdirSync(s.tmpdir), 'temp dir removed').toEqual([]);
    expect(existsSync(s.log)).toBe(false);
  });
});

describe('the install, as-is, under a prefix', () => {
  test('puts every file in place with its final mode, and prints the same overall as --hash-only', () => {
    const files = content('one');
    const s = sandbox(files);
    const hashOnly = run(s, ['--hash-only', s.checkout, ADAPTER]).out;
    const overall = overallOf(files);
    const r = asIs(s, [], overall);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toContain(`${manifest(files)}overall ${overall}\n`);
    expect(hashOnly).toContain(`overall ${overall}`);
    TABLE.forEach((t) => {
      const p = at(s, t.dest);
      expect(readFileSync(p, 'utf8'), t.dest).toBe(files[t.src]);
      expect(modeOf(p), t.dest).toBe(t.mode);
    });
    expect(modeOf(at(s, DEST))).toBe(0o755);
    expect(modeOf(join(at(s, DEST), 'empty'))).toBe(0o555);
    expect(statSync(join(at(s, DEST), 'empty')).uid, 'owner (root on the real Mac; chown is skipped as-is)').toBe(process.getuid!());
    expect(statSync(at(s, DEST)).uid).toBe(process.getuid!());
    expect(readdirSync(join(at(s, DEST), 'empty'))).toEqual([]);
    expect(readdirSync(at(s, DEST)).sort()).toEqual(['courier', 'empty', 'empty-mcp.json', 'settings', 'wake']);
    expect(readdirSync(libexec(s)), 'no staging or old folder left').toEqual(['wideawake']);
    expect(readdirSync(s.tmpdir), 'temp dir removed').toEqual([]);
    expect(existsSync(s.log), 'sudo, chown or launchctl ran').toBe(false);
  });

  test('a shorter hash of 32 characters, in either case, is a prefix match', () => {
    const files = content('one');
    const s = sandbox(files);
    const r = asIs(s, [], overallOf(files).slice(0, 32).toUpperCase());
    expect(r.code).toBe(0);
    expect(readFileSync(at(s, TABLE[0]!.dest), 'utf8')).toBe(files[TABLE[0]!.src]);
  });

  test('a second install replaces the first: the old folder is gone, the new bytes are in', () => {
    const s = sandbox(content('one'));
    expect(asIs(s, [], overallOf(content('one'))).code).toBe(0);
    writeFileSync(join(at(s, DEST), 'extra'), 'stale');
    const two = content('two');
    for (const [rel, text] of Object.entries(two)) writeFileSync(join(s.checkout, rel), text);
    const r = asIs(s, [], overallOf(two));
    expect(r.code).toBe(0);
    expect(readdirSync(at(s, DEST)).sort()).toEqual(['courier', 'empty', 'empty-mcp.json', 'settings', 'wake']);
    expect(readFileSync(at(s, TABLE[0]!.dest), 'utf8')).toBe(two[TABLE[0]!.src]);
    expect(readdirSync(libexec(s))).toEqual(['wideawake']);
  });

  test('a wrong hash puts nothing in place, leaves no staging folder, and exits 1', () => {
    const files = content('one');
    const s = sandbox(files);
    const wrong = sha('wrong');
    const r = asIs(s, [], wrong);
    expect(r.code).toBe(1);
    expect(r.out).toContain('MISMATCH: nothing was put in place');
    expect(r.out).toContain(`overall ${overallOf(files)}`);
    nothingLeft(s);
  });

  test('a wrong hash leaves an earlier install as it was', () => {
    const s = sandbox(content('one'));
    expect(asIs(s, [], overallOf(content('one'))).code).toBe(0);
    for (const [rel, text] of Object.entries(content('two'))) writeFileSync(join(s.checkout, rel), text);
    const r = asIs(s, [], sha('wrong'));
    expect(r.code).toBe(1);
    expect(readFileSync(at(s, TABLE[0]!.dest), 'utf8')).toBe(content('one')[TABLE[0]!.src]);
    expect(readdirSync(libexec(s))).toEqual(['wideawake']);
  });

  test.each([['31 characters', 'a'.repeat(31)], ['65 characters', 'a'.repeat(65)], ['not hex', 'g'.repeat(40)], ['empty', '']])(
    'a hash of %s is refused as malformed before anything is read',
    (_n, hash) => {
      const s = sandbox();
      // A checkout that does not exist: if anything were read, the complaint would be about it.
      const r = run(s, ['--as-is', '--prefix', s.prefix, join(s.root, 'no-such-checkout'), ADAPTER, hash]);
      expect(r.code).not.toBe(0);
      expect(r.err).toContain('the hash must be 32 to 64 hex characters');
      expect(r.out).toBe('');
      nothingLeft(s);
    },
  );

  test('--prefix and --between are refused without --as-is, and --as-is without --prefix', () => {
    const s = sandbox();
    const h = 'a'.repeat(40);
    expect(run(s, ['--prefix', s.prefix, s.checkout, ADAPTER, h]).code).toBe(1);
    expect(run(s, ['--between', '/bin/true', s.checkout, ADAPTER, h]).code).toBe(1);
    expect(run(s, ['--as-is', s.checkout, ADAPTER, h]).code).toBe(1);
    nothingLeft(s);
  });

  test('refuses an adapter name that is not an id', () => {
    const s = sandbox();
    const r = run(s, ['--as-is', '--prefix', s.prefix, s.checkout, '../x', 'a'.repeat(40)]);
    expect(r.code).toBe(1);
    nothingLeft(s);
  });
});

describe('rule 1: root copies only the bytes the admin read took', () => {
  test('a source replaced after the admin read, before the root part, changes nothing installed or hashed', () => {
    const files = content('one');
    const s = sandbox(files);
    const swap = join(s.root, 'swap.sh');
    writeFileSync(swap, `/bin/echo 'other bytes' > "$1/${TABLE[0]!.src}"\n/bin/echo 'other bytes' > "$1/${TABLE[3]!.src}"\n`);
    const r = asIs(s, ['--between', swap], overallOf(files));
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(readFileSync(join(s.checkout, TABLE[0]!.src), 'utf8')).toBe('other bytes\n');
    expect(readFileSync(at(s, TABLE[0]!.dest), 'utf8')).toBe(files[TABLE[0]!.src]);
    expect(readFileSync(at(s, TABLE[3]!.dest), 'utf8')).toBe(files[TABLE[3]!.src]);
    expect(r.out).toContain(`overall ${overallOf(files)}`);
  });

  test('the root part runs through sudo with a cleaned environment and the admin folder, not the checkout', () => {
    const files = content('one');
    const s = sandbox(files);
    const h = overallOf(files);
    const r = run(s, [s.checkout, ADAPTER, h]);
    expect(r.code).toBe(0);
    const calls = readFileSync(s.log, 'utf8').trim().split('\n');
    expect(calls).toHaveLength(1);
    const m = /^sudo env -i PATH=(\S+) zsh -f (\S+) --root (\S+) (\S+)$/.exec(calls[0]!);
    expect(m, calls[0]).not.toBeNull();
    expect(m![1]).toBe(`${s.fakes}:/usr/bin:/bin:/usr/sbin:/sbin`);
    expect(m![2]).toBe(s.copy);
    expect(m![3]!.startsWith(s.tmpdir)).toBe(true);
    expect(m![3]).not.toContain('checkout');
    expect(m![4]).toBe(h);
    expect(readdirSync(s.tmpdir), 'temp dir removed after the fake sudo returned').toEqual([]);
  });
});

describe('links', () => {
  const cases: [string, (s: Sandbox) => void][] = [
    ['at a source final component', (s) => {
      const p = join(s.checkout, TABLE[0]!.src);
      writeFileSync(join(s.root, 'elsewhere'), 'x');
      execRm(p);
      symlinkSync(join(s.root, 'elsewhere'), p);
    }],
    ['at a settings file', (s) => {
      const p = join(s.checkout, TABLE[3]!.src);
      execRm(p);
      symlinkSync(join(s.root, 'elsewhere'), p);
    }],
    ['at mac/', (s) => {
      const p = join(s.checkout, 'mac');
      execMv(p, join(s.root, 'real-mac'));
      symlinkSync(join(s.root, 'real-mac'), p);
    }],
    ['at adapters/<adapter>/deploy', (s) => {
      const p = join(s.checkout, 'adapters', ADAPTER, 'deploy');
      execMv(p, join(s.root, 'real-deploy'));
      symlinkSync(join(s.root, 'real-deploy'), p);
    }],
    ['at the checkout itself', (s) => {
      execMv(s.checkout, join(s.root, 'real-checkout'));
      symlinkSync(join(s.root, 'real-checkout'), s.checkout);
    }],
    ['at a source, pointing at a folder', (s) => {
      const p = join(s.checkout, TABLE[1]!.src);
      execRm(p);
      mkdirSync(join(s.root, 'a-folder'));
      symlinkSync(join(s.root, 'a-folder'), p);
    }],
  ];
  const execRm = (p: string) => spawnSync('/bin/rm', ['-rf', p]);
  const execMv = (a: string, b: string) => spawnSync('/bin/mv', [a, b]);
  test.each(cases)('a link %s is refused, the temp dir is gone and nothing is staged', (_name, plant) => {
    const files = content('one');
    const s = sandbox(files);
    writeFileSync(join(s.root, 'elsewhere'), 'x');
    plant(s);
    const r = asIs(s, [], overallOf(files));
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/refused/);
    expect(r.out).toBe('');
    nothingLeft(s);
    const h = run(s, ['--hash-only', s.checkout, ADAPTER]);
    expect(h.code).toBe(1);
    expect(readdirSync(s.tmpdir)).toEqual([]);
  });

  test('a source that is a folder is refused', () => {
    const files = content('one');
    const s = sandbox(files);
    spawnSync('/bin/rm', ['-f', join(s.checkout, TABLE[2]!.src)]);
    mkdirSync(join(s.checkout, TABLE[2]!.src));
    const r = asIs(s, [], overallOf(files));
    expect(r.code).toBe(1);
    nothingLeft(s);
  });

  test('the installer itself, run through a link, is refused', () => {
    const files = content('one');
    const s = sandbox(files);
    const link = join(s.root, 'linked-install');
    symlinkSync(s.copy, link);
    const r = run(s, ['--as-is', '--prefix', s.prefix, s.checkout, ADAPTER, overallOf(files)], { script: link });
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('refused');
    nothingLeft(s);
  });
});

describe('the folders it installs into', () => {
  test.each([
    ['usr/local is group-writable', (s: Sandbox) => chmodSync(join(s.prefix, 'usr/local'), 0o775)],
    ['LaunchAgents is other-writable', (s: Sandbox) => chmodSync(join(s.prefix, 'Library/LaunchAgents'), 0o757)],
    ['libexec is a link', (s: Sandbox) => { mkdirSync(join(s.root, 'elsewhere-dir')); symlinkSync(join(s.root, 'elsewhere-dir'), join(s.prefix, 'usr/local/libexec')); }],
    ['libexec is group-writable', (s: Sandbox) => { mkdirSync(join(s.prefix, 'usr/local/libexec')); chmodSync(join(s.prefix, 'usr/local/libexec'), 0o775); }],
    ['usr/local is missing', (s: Sandbox) => { spawnSync('/bin/rm', ['-rf', join(s.prefix, 'usr/local')]); }],
  ])('is refused when %s', (_n, plant) => {
    const files = content('one');
    const s = sandbox(files);
    plant(s);
    const r = asIs(s, [], overallOf(files));
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('refused');
    expect(existsSync(at(s, DEST))).toBe(false);
    expect(readdirSync(at(s, AGENTS))).toEqual([]);
    expect(readdirSync(s.tmpdir)).toEqual([]);
    expect(existsSync(s.log)).toBe(false);
  });

  test('a plist destination that is a folder is refused before anything is moved', () => {
    const files = content('one');
    const s = sandbox(files);
    mkdirSync(at(s, TABLE[4]!.dest));
    const r = asIs(s, [], overallOf(files));
    expect(r.code).toBe(1);
    expect(existsSync(at(s, DEST))).toBe(false);
    expect(readdirSync(libexec(s))).toEqual([]);
  });
});

describe('rule 2: the first-run line hashes the kept copy', () => {
  const line = readFileSync(join(here, 'first-run.txt'), 'utf8');
  test('first-run.txt is one line, as specified', () => {
    expect(line).toBe('/bin/rm -f ~/wideawake-install && /bin/cp -P <checkout>/mac/install/wideawake-install ~/wideawake-install && /bin/test -f ~/wideawake-install -a ! -h ~/wideawake-install && /sbin/sha256 -q ~/wideawake-install\n');
  });

  function typeIt(checkoutRoot: string, home: string) {
    const typed = line.replace('<checkout>', checkoutRoot);
    return spawnSync('/bin/zsh', ['-f', '-c', typed], { encoding: 'utf8', env: { HOME: home, PATH: '/usr/bin:/bin' }, timeout: 60_000 });
  }

  test('prints the hash of the kept copy in the home folder', () => {
    const s = sandbox();
    mkdirSync(join(s.checkout, 'mac/install'), { recursive: true });
    copyFileSync(INSTALLER, join(s.checkout, 'mac/install/wideawake-install'));
    const home = join(s.root, 'home');
    mkdirSync(home);
    const r = typeIt(s.checkout, home);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`${sha(readFileSync(INSTALLER))}\n`);
    expect(sha(readFileSync(join(home, 'wideawake-install')))).toBe(r.stdout.trim());
    expect(statSync(join(home, 'wideawake-install')).isFile()).toBe(true);
  });

  test('a link left at the kept-copy path is removed, never written through', () => {
    const s = sandbox();
    mkdirSync(join(s.checkout, 'mac/install'), { recursive: true });
    const src = join(s.checkout, 'mac/install/wideawake-install');
    const home = join(s.root, 'home');
    mkdirSync(home);
    // First run, the source a link: nothing printed, and the link is copied as a link to the kept-copy path.
    symlinkSync(INSTALLER, src);
    expect(typeIt(s.checkout, home)).toMatchObject({ status: 1, stdout: '' });
    // Planted by a session: the kept-copy path is a link to a decoy file.
    const decoy = join(home, 'decoy');
    writeFileSync(decoy, 'decoy bytes\n');
    spawnSync('/bin/rm', ['-f', join(home, 'wideawake-install')]);
    symlinkSync(decoy, join(home, 'wideawake-install'));
    // Second run, the source now a plain file.
    spawnSync('/bin/rm', ['-f', src]);
    copyFileSync(INSTALLER, src);
    const r = typeIt(s.checkout, home);
    expect(readFileSync(decoy, 'utf8')).toBe('decoy bytes\n');
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`${sha(readFileSync(INSTALLER))}\n`);
    expect(lstatSync(join(home, 'wideawake-install')).isSymbolicLink()).toBe(false);
  });

  test('with the source a link, prints nothing and exits non-zero', () => {
    const s = sandbox();
    mkdirSync(join(s.checkout, 'mac/install'), { recursive: true });
    symlinkSync(INSTALLER, join(s.checkout, 'mac/install/wideawake-install'));
    const home = join(s.root, 'home');
    mkdirSync(home);
    const r = typeIt(s.checkout, home);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
  });
});

describe('the adapter files', () => {
  const dir = join(repo, 'examples', 'adapters', 'tea-stand', 'deploy', 'mac');
  const plist = (name: string) => {
    const r = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(dir, name)], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout) as Record<string, unknown>;
  };
  const ARGS = (job: string) => ['/usr/bin/env', '-i', 'PATH=/usr/bin:/bin:/usr/sbin:/sbin', 'HOME=/usr/local/libexec/wideawake/empty', '/bin/zsh', '-f', `/usr/local/libexec/wideawake/${job}`];

  test('courier.plist', () => {
    expect(plist('courier.plist')).toEqual({
      Label: 'local.wideawake.courier', ProgramArguments: ARGS('courier'),
      WorkingDirectory: '/usr/local/libexec/wideawake/empty', StandardOutPath: '/dev/null', StandardErrorPath: '/dev/null',
      StartInterval: 60, RunAtLoad: true,
    });
  });

  test('wake.plist watches the flag, and has no RunAtLoad', () => {
    const settings = readFileSync(join(dir, 'settings'), 'utf8');
    const base = /^base=(.*)$/m.exec(settings)![1];
    const p = plist('wake.plist');
    expect(p).toEqual({
      Label: 'local.wideawake.wake', ProgramArguments: ARGS('wake'),
      WorkingDirectory: '/usr/local/libexec/wideawake/empty', StandardOutPath: '/dev/null', StandardErrorPath: '/dev/null',
      WatchPaths: [`${base}/spool/flag`],
    });
    expect('RunAtLoad' in p).toBe(false);
  });

  test('the settings file is accepted by the courier', () => {
    const r = spawnSync('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin', `HOME=${tmpdir()}`, '/bin/zsh', '-f', join(repo, 'mac/courier/courier'), '--check-settings', join(dir, 'settings')], { encoding: 'utf8', timeout: 60_000 });
    expect(r.stdout).toBe('ok\n');
    expect(r.status).toBe(0);
  });

  test('the installed files name no git, python or node', () => {
    for (const f of ['settings', 'courier.plist', 'wake.plist']) expect(readFileSync(join(dir, f), 'utf8')).not.toMatch(/\b(git|python|node)\b/i);
    expect(readFileSync(INSTALLER, 'utf8')).not.toMatch(/\b(git|python[0-9.]*|node|npx)\b/i);
  });
});

