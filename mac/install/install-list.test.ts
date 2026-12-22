import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testCopy } from '../courier/harness.ts';

// A settings file in the list form goes through the installer as any other settings file does: the installer needs no change.
// The installer is run as in install.test.ts (--as-is under a prefix, fakes for sudo, chown and launchctl); that file is not touched.

const here = import.meta.dirname;
const repo = join(here, '..', '..');
const INSTALLER = join(here, 'wideawake-install');
const ADAPTER = 'example-adapter';
const LABEL = 'local.wideawake';
const DEST = '/usr/local/libexec/wideawake';
const AGENTS = '/Library/LaunchAgents';
const TABLE_LINE = 'readonly ZSH=/bin/zsh ENV=/usr/bin/env SUDO=/usr/bin/sudo MKTEMP=/usr/bin/mktemp SHA=/sbin/sha256 CP=/bin/cp RM=/bin/rm MV=/bin/mv MKDIR=/bin/mkdir CHMOD=/bin/chmod CHOWN=/usr/sbin/chown LAUNCHCTL=/bin/launchctl SAFE_PATH=/usr/bin:/bin:/usr/sbin:/sbin';

const TABLE = [
  { src: 'mac/courier/courier', dest: `${DEST}/courier` },
  { src: 'mac/courier/wake', dest: `${DEST}/wake` },
  { src: 'mac/courier/empty-mcp.json', dest: `${DEST}/empty-mcp.json` },
  { src: `adapters/${ADAPTER}/deploy/mac/settings`, dest: `${DEST}/settings` },
  { src: `adapters/${ADAPTER}/deploy/mac/courier.plist`, dest: `${AGENTS}/${LABEL}.courier.plist` },
  { src: `adapters/${ADAPTER}/deploy/mac/wake.plist`, dest: `${AGENTS}/${LABEL}.wake.plist` },
];

const sha = (b: string) => createHash('sha256').update(b).digest('hex');

describe('a list-form settings file through the installer', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'inst-list-')));
  afterAll(() => {
    // the installed folder is read-only, so it is opened up before the root goes
    spawnSync('/bin/chmod', ['-R', 'u+w', root]);
    rmSync(root, { recursive: true, force: true });
  });
  const home = join(root, 'home');
  const listFile = join(root, 'etc', 'machine');
  mkdirSync(join(root, 'etc'), { recursive: true });
  mkdirSync(home);
  const uid = process.getuid!();
  const settings = [`uid=${uid}`, 'user=tester', `home=${home}`, `base=${home}/wideawake`, `claude=${home}/.local/bin/claude`, `list=${listFile}`].join('\n') + '\n';
  writeFileSync(listFile, ['format=1', 'user=tester', 'rules_page=/etc/example/rules', 'managed_settings=/etc/example/managed', 'project.alpha.repo=/repos/alpha', `project.alpha.spool=${home}/alpha-spool`, 'project.alpha.site=alpha.example.test', ''].join('\n'));
  chmodSync(listFile, 0o644);

  const files: Record<string, string> = Object.fromEntries(TABLE.map((t) => [t.src, `made-up ${t.src}\n`]));
  files[TABLE[3]!.src] = settings;
  const manifest = TABLE.map((t) => `${sha(files[t.src]!)}  ${t.dest}\n`).join('');
  const overall = sha(manifest);

  const checkout = join(root, 'checkout');
  const prefix = join(root, 'prefix');
  const tmp = join(root, 'tmp');
  const fakes = join(root, 'fakes');
  const log = join(root, 'fake.log');
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(checkout, rel, '..'), { recursive: true });
    writeFileSync(join(checkout, rel), text);
  }
  for (const d of ['usr/local', 'Library/LaunchAgents']) {
    mkdirSync(join(prefix, d), { recursive: true });
    chmodSync(join(prefix, d), 0o755);
  }
  mkdirSync(tmp);
  mkdirSync(fakes);
  for (const name of ['sudo', 'chown', 'launchctl']) {
    writeFileSync(join(fakes, name), `#!/bin/sh\nprintf '%s %s\\n' "${name}" "$*" >> '${log}'\nexit 0\n`);
    chmodSync(join(fakes, name), 0o755);
  }
  const lines = readFileSync(INSTALLER, 'utf8').split('\n');
  const at = lines.flatMap((l, i) => (l === TABLE_LINE ? [i] : []));
  if (at.length !== 1) throw new Error(`expected one program-table line, found ${at.length}`);
  lines[at[0]!] = `readonly ZSH=zsh ENV=env SUDO=sudo MKTEMP=mktemp SHA=sha256 CP=cp RM=rm MV=mv MKDIR=mkdir CHMOD=chmod CHOWN=chown LAUNCHCTL=launchctl SAFE_PATH=${fakes}:/usr/bin:/bin:/usr/sbin:/sbin`;
  const p = lines.flatMap((l, i) => (l === 'path=()' ? [i] : []));
  if (p.length !== 1) throw new Error('expected one path=() line');
  lines[p[0]!] = 'path=(${(s.:.)PATH})';
  const copy = join(root, 'wideawake-install');
  writeFileSync(copy, lines.join('\n'));
  chmodSync(copy, 0o755);

  const run = (args: string[]) => {
    const r = spawnSync('/usr/bin/env', ['-i', `PATH=${fakes}:/usr/bin:/bin:/usr/sbin:/sbin`, `TMPDIR=${tmp}`, `HOME=${root}`, '/bin/zsh', '-f', copy, ...args], { encoding: 'utf8', timeout: 60_000 });
    return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
  };

  test('the manifest names the settings file with its hash, and --hash-only and the install print the same overall', () => {
    const only = run(['--hash-only', checkout, ADAPTER]);
    expect(only).toMatchObject({ code: 0, err: '' });
    expect(only.out).toBe(`${manifest}overall ${overall}\n`);
    expect(only.out).toContain(`${sha(settings)}  ${DEST}/settings\n`);
  });

  test('--as-is puts it in place unchanged and read-only, with one uid line of the shape the installer matches', () => {
    const r = run(['--as-is', '--prefix', prefix, checkout, ADAPTER, overall]);
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(r.out).toContain(`${manifest}overall ${overall}\n`);
    const placed = join(prefix, DEST, 'settings');
    expect(readFileSync(placed, 'utf8')).toBe(settings);
    expect(statSync(placed).mode & 0o777).toBe(0o444);
    // The line is there, once, as `uid=<digits>`, the shape the installer's loop matches. The read itself is skipped under --as-is, so it is not tested here.
    const uidLines = readFileSync(placed, 'utf8').split('\n').filter((l) => /^uid=[0-9]+$/.test(l));
    expect(uidLines).toEqual([`uid=${uid}`]);
    expect(readdirSync(tmp), 'temp dir removed').toEqual([]);
    expect(existsSync(log), 'sudo, chown or launchctl ran').toBe(false);
  });

  test('the installed file is accepted by the courier as a list', () => {
    const dir = join(root, 'courier-copy');
    const c = testCopy(join(repo, 'mac/courier/courier'), dir);
    const r = spawnSync('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin', `HOME=${tmpdir()}`, '/bin/zsh', '-f', c, '--check-list', join(prefix, DEST, 'settings')], { encoding: 'utf8', timeout: 60_000 });
    expect(r.stdout).toBe('run alpha\n');
    expect(r.status).toBe(0);
  });
});
