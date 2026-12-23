import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// The installer's second form: a project folder that holds the package's three files and its own three.
// The installer is run as in install.test.ts (--as-is under a prefix, fakes for sudo, chown and launchctl).

const INSTALLER = join(import.meta.dirname, 'wideawake-install');
const ADAPTER = 'example-adapter';
const DEST = '/usr/local/libexec/wideawake';
const AGENTS = '/Library/LaunchAgents';
const TABLE_LINE = 'readonly ZSH=/bin/zsh ENV=/usr/bin/env SUDO=/usr/bin/sudo MKTEMP=/usr/bin/mktemp SHA=/sbin/sha256 CP=/bin/cp RM=/bin/rm MV=/bin/mv MKDIR=/bin/mkdir CHMOD=/bin/chmod CHOWN=/usr/sbin/chown LAUNCHCTL=/bin/launchctl SAFE_PATH=/usr/bin:/bin:/usr/sbin:/sbin';

// The six files, in the installer's table order: name, source in each form, destination, final mode.
const TABLE = [
  { name: 'courier', own: 'mac/courier/courier', project: 'node_modules/wideawake/mac/courier/courier', dest: `${DEST}/courier`, mode: 0o555 },
  { name: 'wake', own: 'mac/courier/wake', project: 'node_modules/wideawake/mac/courier/wake', dest: `${DEST}/wake`, mode: 0o555 },
  { name: 'empty-mcp.json', own: 'mac/courier/empty-mcp.json', project: 'node_modules/wideawake/mac/courier/empty-mcp.json', dest: `${DEST}/empty-mcp.json`, mode: 0o444 },
  { name: 'settings', own: `adapters/${ADAPTER}/deploy/mac/settings`, project: 'deploy/mac/settings', dest: `${DEST}/settings`, mode: 0o444 },
  { name: 'courier.plist', own: `adapters/${ADAPTER}/deploy/mac/courier.plist`, project: 'deploy/mac/courier.plist', dest: `${AGENTS}/local.wideawake.courier.plist`, mode: 0o644 },
  { name: 'wake.plist', own: `adapters/${ADAPTER}/deploy/mac/wake.plist`, project: 'deploy/mac/wake.plist', dest: `${AGENTS}/local.wideawake.wake.plist`, mode: 0o644 },
];
const SOURCES = TABLE.map((t) => t.project);
const bytes = (name: string) => `made-up ${name}\n`;

// What the installer prints for those bytes, written out.
const MANIFEST = [
  '26ff3071078163ec7590b43fae40b92f0acde7dcf283ef46007ca40c235f60cc  /usr/local/libexec/wideawake/courier',
  'ace1ff3a0d0ed1ccbda268646427d9b2c6b32ae7d109de354495d0f03d761337  /usr/local/libexec/wideawake/wake',
  '9aed1c0eb51bdee7bf7ee03be9244e3e24c2946ab0cf4cebf595bc6591f9b623  /usr/local/libexec/wideawake/empty-mcp.json',
  'f754d0e9ac172fb41cfb4f9b805aa9d5ab7441d026354a76f912b09cd558d494  /usr/local/libexec/wideawake/settings',
  '4e13a575b31d0cc0f1338013ab7972b3c9112f779641130b9f0367dcd43c7b88  /Library/LaunchAgents/local.wideawake.courier.plist',
  'e66dd89a2b40533e385e38be2786054571550e1da7d64d76dcb6102a8fcf85f6  /Library/LaunchAgents/local.wideawake.wake.plist',
  '',
].join('\n');
const OVERALL = '7fa1faaa662beb78358eb21f0108787ad37787735f3dbaa6d4eeabcc7b28a4f3';
const HASHED = `${MANIFEST}overall ${OVERALL}\n`;
const INSTALLED = `${HASHED}in place\nlaunchd steps skipped\n`;
const SHAPE = 'wideawake-install: refused: the hash must be 32 to 64 hex characters\n';

const roots: string[] = [];
afterAll(() => {
  // the installed folders are read-only, so they are opened up before each root goes
  for (const root of roots) {
    spawnSync('/bin/chmod', ['-R', 'u+w', root]);
    rmSync(root, { recursive: true, force: true });
  }
});

interface Sandbox { root: string; checkout: string; project: string; prefix: string; tmpdir: string; fakes: string; copy: string; log: string }

function sandbox(): Sandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'inst-project-')));
  roots.push(root);
  const s: Sandbox = { root, checkout: join(root, 'checkout'), project: join(root, 'project'), prefix: join(root, 'prefix'), tmpdir: join(root, 'tmp'), fakes: join(root, 'fakes'), copy: join(root, 'wideawake-install'), log: join(root, 'fake.log') };
  for (const t of TABLE) {
    for (const file of [join(s.checkout, t.own), join(s.project, t.project)]) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes(t.name));
    }
  }
  for (const d of ['usr/local', 'Library/LaunchAgents']) { mkdirSync(join(s.prefix, d), { recursive: true }); chmodSync(join(s.prefix, d), 0o755); }
  mkdirSync(s.tmpdir);
  mkdirSync(s.fakes);
  for (const name of ['sudo', 'chown', 'launchctl']) {
    writeFileSync(join(s.fakes, name), `#!/bin/sh\nprintf '%s %s\\n' "${name}" "$*" >> '${s.log}'\nexit 0\n`);
    chmodSync(join(s.fakes, name), 0o755);
  }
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

function run(s: Sandbox, args: string[]) {
  const r = spawnSync('/usr/bin/env', ['-i', `PATH=${s.fakes}:/usr/bin:/bin:/usr/sbin:/sbin`, `TMPDIR=${s.tmpdir}`, `HOME=${s.root}`, '/bin/zsh', '-f', s.copy, ...args], { encoding: 'utf8', timeout: 60_000 });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}
const asIs = (s: Sandbox, ...args: string[]) => run(s, ['--as-is', '--prefix', s.prefix, ...args]);
const at = (s: Sandbox, real: string) => join(s.prefix, real);
const nothingLeft = (s: Sandbox) => {
  const libexec = at(s, '/usr/local/libexec');
  expect(readdirSync(s.tmpdir), 'the admin temp dir').toEqual([]);
  expect(existsSync(at(s, DEST)), 'program folder').toBe(false);
  expect(readdirSync(at(s, AGENTS)), 'LaunchAgents').toEqual([]);
  expect(existsSync(libexec) ? readdirSync(libexec) : [], 'libexec').toEqual([]);
  expect(existsSync(s.log), 'a fake ran').toBe(false);
};
/** Both of the project's forms give this one refusal, print nothing, and leave nothing. */
const refused = (s: Sandbox, project: string, message: string) => {
  const expected = { code: 1, out: '', err: `wideawake-install: ${message}\n` };
  expect(asIs(s, project, OVERALL)).toEqual(expected);
  expect(run(s, ['--hash-only', project])).toEqual(expected);
  nothingLeft(s);
};
/** Moves the thing at path aside and leaves a link to it there. */
const linkAway = (s: Sandbox, path: string) => {
  const real = join(s.root, 'moved-aside');
  renameSync(path, real);
  symlinkSync(real, path);
};

describe('the project form', () => {
  test('installs the package\'s three files and the project\'s three', () => {
    const s = sandbox();
    expect(asIs(s, s.project, OVERALL)).toEqual({ code: 0, err: '', out: INSTALLED });
    for (const t of TABLE) {
      expect(readFileSync(at(s, t.dest), 'utf8'), t.dest).toBe(bytes(t.name));
      expect(statSync(at(s, t.dest)).mode & 0o777, t.dest).toBe(t.mode);
    }
    expect(readdirSync(at(s, DEST)).sort()).toEqual(['courier', 'empty', 'empty-mcp.json', 'settings', 'wake']);
    expect(readdirSync(s.tmpdir), 'temp dir removed').toEqual([]);
    expect(existsSync(s.log), 'sudo, chown or launchctl ran').toBe(false);
  });

  test('--hash-only gives the hash that the install then takes', () => {
    const s = sandbox();
    const only = run(s, ['--hash-only', s.project]);
    expect(only).toEqual({ code: 0, err: '', out: HASHED });
    const overall = /^overall ([0-9a-f]{64})$/m.exec(only.out)![1]!;
    expect(asIs(s, s.project, overall)).toEqual({ code: 0, err: '', out: INSTALLED });
  });

  test('a well-shaped wrong hash prints the manifest and puts nothing in place', () => {
    const s = sandbox();
    expect(asIs(s, s.project, '0'.repeat(64))).toEqual({ code: 1, err: '', out: `${HASHED}MISMATCH: nothing was put in place\n` });
    nothingLeft(s);
  });

  test('the same six files give the same overall hash in both forms', () => {
    const s = sandbox();
    const own = run(s, ['--hash-only', s.checkout, ADAPTER]);
    const project = run(s, ['--hash-only', s.project]);
    const computed = createHash('sha256').update(MANIFEST).digest('hex');
    expect(computed).toBe(OVERALL);
    expect(own.out).toContain(`overall ${computed}\n`);
    expect(project.out).toContain(`overall ${computed}\n`);
  });

  test('the root part gets the read folder and the hash through sudo, not the project folder', () => {
    const s = sandbox();
    expect(run(s, [s.project, OVERALL])).toMatchObject({ code: 0, err: '' });
    const calls = readFileSync(s.log, 'utf8').trim().split('\n');
    expect(calls).toHaveLength(1);
    const m = /^sudo env -i PATH=\S+ zsh -f \S+ --root (\S+) (\S+)$/.exec(calls[0]!);
    expect(m, calls[0]).not.toBeNull();
    expect(m![1]!.startsWith(s.tmpdir)).toBe(true);
    expect(m![2]).toBe(OVERALL);
    expect(readdirSync(s.tmpdir)).toEqual([]);
  });

  test.each(['node_modules', 'node_modules/wideawake', 'deploy', 'deploy/mac/settings'])('a link at %s is refused by name, and nothing is left', (rel) => {
    const s = sandbox();
    linkAway(s, join(s.project, rel));
    refused(s, s.project, `refused: a link at ${s.project}/${rel}`);
  });

  test.each(SOURCES)('a missing %s is refused by name', (rel) => {
    const s = sandbox();
    rmSync(join(s.project, rel));
    refused(s, s.project, `refused: not a plain file: ${s.project}/${rel}`);
  });

  test('a project folder that is a link is refused', () => {
    const s = sandbox();
    linkAway(s, s.project);
    refused(s, s.project, 'refused: the project folder is a link or not a folder');
  });

  test.each([['relative', 'project'], ['ending in a slash', '/tmp/project/'], ['holding two dots', '/tmp/../project'], ['holding a space', '/tmp/a project']])(
    'a project folder path %s is refused',
    (_n, path) => {
      const s = sandbox();
      refused(s, path, 'refused: the project folder path is misshapen');
    },
  );

  test('two arguments whose second is an adapter name are refused: the hash is misshapen', () => {
    const s = sandbox();
    // A folder that does not exist: if anything were read, the complaint would be about it.
    expect(asIs(s, join(s.root, 'no-such-folder'), ADAPTER)).toEqual({ code: 1, out: '', err: SHAPE });
    nothingLeft(s);
  });
});

describe('a source replaced after the admin read, in the project form', () => {
  test('changes nothing in what is installed', () => {
    const s = sandbox();
    const source = 'node_modules/wideawake/mac/courier/courier';
    const swap = join(s.root, 'swap.sh');
    writeFileSync(swap, `/bin/echo 'other bytes' > "$1/${source}"\n`);
    expect(asIs(s, '--between', swap, s.project, OVERALL)).toEqual({ code: 0, err: '', out: INSTALLED });
    expect(readFileSync(join(s.project, source), 'utf8')).toBe('other bytes\n');
    expect(readFileSync(at(s, TABLE[0]!.dest), 'utf8')).toBe(bytes('courier'));
  });
});

describe('an empty adapter name stays the checkout\'s form', () => {
  const misshapen = { code: 1, out: '', err: 'wideawake-install: refused: the adapter name is misshapen\n' };

  test('as an install', () => {
    const s = sandbox();
    expect(asIs(s, s.checkout, '', OVERALL)).toEqual(misshapen);
    nothingLeft(s);
  });

  test('with --hash-only', () => {
    const s = sandbox();
    expect(run(s, ['--hash-only', s.checkout, ''])).toEqual(misshapen);
    nothingLeft(s);
  });
});

describe('the usage text', () => {
  test('names all four lines', () => {
    const s = sandbox();
    expect(run(s, [])).toEqual({
      code: 2,
      out: '',
      err: 'usage: wideawake-install <checkout> <adapter> <hash>\n'
        + '       wideawake-install --hash-only <checkout> <adapter>\n'
        + '       wideawake-install <project folder> <hash>\n'
        + '       wideawake-install --hash-only <project folder>\n',
    });
    nothingLeft(s);
  });
});

describe('today\'s forms print what they printed', () => {
  test('--hash-only and the install', () => {
    const s = sandbox();
    expect(run(s, ['--hash-only', s.checkout, ADAPTER])).toEqual({ code: 0, err: '', out: HASHED });
    expect(asIs(s, s.checkout, ADAPTER, OVERALL)).toEqual({ code: 0, err: '', out: INSTALLED });
  });

  test('the refusals', () => {
    const s = sandbox();
    const err = (message: string) => ({ code: 1, out: '', err: `wideawake-install: ${message}\n` });
    expect(asIs(s, 'checkout', ADAPTER, OVERALL)).toEqual(err('refused: the checkout path is misshapen'));
    expect(asIs(s, s.checkout, '../x', OVERALL)).toEqual(err('refused: the adapter name is misshapen'));
    expect(asIs(s, join(s.root, 'no-such-folder'), ADAPTER, OVERALL)).toEqual(err('refused: the checkout is a link or not a folder'));
    expect(asIs(s, s.checkout, ADAPTER, 'abc')).toEqual({ code: 1, out: '', err: SHAPE });
    rmSync(join(s.checkout, 'mac/courier/wake'));
    expect(asIs(s, s.checkout, ADAPTER, OVERALL)).toEqual(err(`refused: not a plain file: ${s.checkout}/mac/courier/wake`));
    linkAway(s, join(s.checkout, 'mac'));
    expect(run(s, ['--hash-only', s.checkout, ADAPTER])).toEqual(err(`refused: a link at ${s.checkout}/mac`));
    nothingLeft(s);
  });
});
