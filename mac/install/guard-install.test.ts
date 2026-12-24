import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { GENESIS_PREV, readChain } from '../../guard/ledger.ts';
import { loadPins } from '../../guard/pins.ts';
import { fingerprint, testKeyPair } from '../../guard/sign.ts';
import { cleanTmp, makeTmp, TMP_BASE } from '../../guard/test-tmp.ts';
import { DEV_TOOLS } from '../../core/scripts/test/dev-tools.mjs';

const DEV_LINES = Object.entries(DEV_TOOLS).map(([k, v]) => `${k}=${v}`);

const here = import.meta.dirname;
const INSTALLER = join(here, 'guard-install');
const GUARD_SRC = join(here, '..', '..', 'guard');
const PROJECT = 'acme-shop';
const OWNER = 'owner';
const GUARD_USER = `_guard_${PROJECT}`;
const CHECK_USER = `_check_${PROJECT}`;
const REPO = `/Users/${OWNER}/Projects/${PROJECT}`;
const INBOX_ROOT = `/Users/${OWNER}/Shared/guard`;
const INBOX = `${INBOX_ROOT}/${PROJECT}/inbox`;
const MAIN = 'a'.repeat(40);
const SENTINEL = 'SENTINEL-APP-KEY-BODY-0123456789';
const APP_KEY = `-----BEGIN RSA PRIVATE KEY-----\n${SENTINEL}\n-----END RSA PRIVATE KEY-----\n`;
const DOWNLOAD = '/Users/owner/Downloads/acme-shop-app.private-key.pem';
const NODE_PINNED = '/opt/homebrew/bin/node';

interface Box { root: string; prefix: string; scratch: string; installer: string; stage: string; args: string[] }

/** The files the manifest covers, relative to the top of a wideawake tree: the pinned guard program, the plist, the installer. */
function covered(top: string): string[] {
  const ts = readdirSync(join(top, 'guard')).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts') && n !== 'test-tmp.ts').map((n) => `guard/${n}`);
  return [...ts, 'guard/guard.plist', 'mac/install/guard-install'].sort();
}
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
/** The manifest, computed here on its own: a sorted list of "<path> <sha256>" lines, then the sha256 of that list. */
function manifestOf(top: string): string {
  return sha256(covered(top).map((f) => `${f} ${sha256(readFileSync(join(top, f)))}\n`).join(''));
}
/** Copies the covered files of this tree into <top>, as his root-owned staging folder would hold them. */
function stageTree(top: string): string {
  const src = join(here, '..', '..');
  for (const f of covered(src)) {
    mkdirSync(join(top, f, '..'), { recursive: true, mode: 0o755 });
    copyFileSync(join(src, f), join(top, f));
    chmodSync(join(top, f), f.endsWith('guard-install') ? 0o755 : 0o644);
  }
  return join(top, 'mac/install/guard-install');
}
const STAGE_REL = 'private/var/db/wideawake-guard-stage/c0ffee';

/** A prefix with a made-up sessions' repository in it, the reviewed code staged under it, and the made-up files the installer is given. */
function box(): Box {
  const root = makeTmp('guard-install');
  const prefix = join(root, 'prefix');
  const scratch = join(root, 'scratch');
  const git = join(prefix, REPO, '.git');
  for (const d of ['refs/heads', 'objects/info', 'info', 'refs/replace']) mkdirSync(join(git, d), { recursive: true });
  for (const f of ['HEAD', 'config', 'refs/heads/main', 'packed-refs', 'info/grafts', 'objects/info/alternates']) {
    writeFileSync(join(git, f), f === 'config' ? '[core]\n\tbare = false\n[remote "origin"]\n\turl = x\n' : 'x\n');
  }
  // the download, a node under a made-up Homebrew prefix, and the developer-tools link
  mkdirSync(join(prefix, 'Users/owner/Downloads'), { recursive: true });
  writeFileSync(join(prefix, DOWNLOAD), APP_KEY);
  mkdirSync(join(prefix, 'opt/homebrew/bin'), { recursive: true });
  writeFileSync(join(prefix, NODE_PINNED), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
  mkdirSync(join(prefix, 'Library/Developer/CommandLineTools'), { recursive: true });
  mkdirSync(join(prefix, 'private/var/db'), { recursive: true });
  symlinkSync(join(realpathSync(prefix), 'Library/Developer/CommandLineTools'), join(prefix, 'private/var/db/xcode_select_link'));
  mkdirSync(scratch);
  // the reviewed code and the two given files, staged where only "root" (in a dry run: the runner) can write
  const stage = join(realpathSync(prefix), STAGE_REL);
  const installer = stageTree(stage);
  mkdirSync(join(stage, 'inputs'), { mode: 0o755 });
  writeFileSync(join(stage, 'inputs/check-runner'), 'made-up check runner\n', { mode: 0o644 });
  writeFileSync(join(stage, 'inputs/dashboard-keys.pem'), 'made-up dashboard keys\n', { mode: 0o644 });
  const args = [
    '--dry-run', '--prefix', prefix, '--project', PROJECT, '--session-user', OWNER, '--repo', REPO, '--inbox-root', INBOX_ROOT,
    '--target-url', `https://example.test/acme/${PROJECT}.git`, '--app-id', '12345', '--installation-id', '67890',
    '--node', NODE_PINNED, '--session-group', 'staff', '--check-runner', join(stage, 'inputs/check-runner'), '--dashboard-keys', join(stage, 'inputs/dashboard-keys.pem'),
    '--expect', manifestOf(stage),
  ];
  return { root, prefix, scratch, installer, stage, args };
}

function run(b: Box, input: string, args: string[] = b.args, env: string[] = []) {
  const r = spawnSync('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin:/usr/sbin:/sbin', ...env, `TMPDIR=${b.scratch}`, `HOME=${b.root}`, ...DEV_LINES, '/bin/zsh', '-f', b.installer, ...args], { encoding: 'utf8', input, timeout: 60_000 });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}
// Rows that start more than one program give them a group of their own. What is left of it is ended after the row, also
// when the row failed or ran out of time: ending the shell alone leaves the rest running.
const groups = new Set<number>();
function startGroup(file: string, args: string[], env?: NodeJS.ProcessEnv) {
  const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], detached: true, env });
  if (child.pid !== undefined) groups.add(child.pid);
  return child;
}
afterEach(() => {
  for (const pid of groups) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // Nothing of it is left.
    }
  }
  groups.clear();
});
/** Runs a line of bash with the installer and its arguments as "$@", with nothing on the input, for `ms` at most. */
async function bash(b: Box, line: string, ms = 40_000) {
  const child = startGroup('/bin/bash', ['-c', line, 'bash', b.installer, ...b.args], { PATH: '/usr/bin:/bin', TMPDIR: b.scratch });
  let [out, err] = ['', ''];
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  child.stdin.end();
  const stop = setTimeout(() => process.kill(-child.pid!, 'SIGKILL'), ms);
  const status = await new Promise<number | null>((res) => child.on('close', res));
  clearTimeout(stop);
  return { status, stdout: out, stderr: err };
}
const ANSWERS = `yes\n${DOWNLOAD}\n${APP_KEY}${MAIN}\n`;
const lines = (out: string) => out.split('\n');
const cmds = (out: string) => lines(out).filter((l) => l.startsWith('+ '));
const stepOf = (out: string, n: number) => {
  const all = lines(out);
  const from = all.findIndex((l) => l.startsWith(`== step ${n}:`));
  const to = all.findIndex((l) => l.startsWith(`== step ${n + 1}:`));
  return all.slice(from + 1, to === -1 ? undefined : to).filter((l) => l.startsWith('+ '));
};
const modeOf = (p: string) => statSync(p).mode & 0o7777;

/** The installer leaves 555 folders under the prefix; they must be opened before the temp folder can be removed. */
function unlock(dir: string): void {
  if (!existsSync(dir)) return;
  chmodSync(dir, 0o755);
  for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) unlock(join(dir, e.name));
}
afterEach(() => {
  for (const d of readdirSync(tmpdir())) if (d.startsWith(`${TMP_BASE}guard-install`)) unlock(join(tmpdir(), d));
  cleanTmp();
});

describe('refusals', () => {
  test('without yes, it prints no command and writes nothing', () => {
    const b = box();
    const before = readdirSync(b.prefix);
    for (const input of ['no\n', '', 'Yes\n', 'yes please\n']) {
      const r = run(b, input);
      expect(r.code, input).toBe(1);
      expect(cmds(r.out), input).toEqual([]);
      expect(r.err).toContain('nothing was done');
    }
    expect(readdirSync(b.prefix)).toEqual(before);
  });

  test('--dry-run without --prefix is refused, and --prefix without --dry-run is refused', () => {
    const b = box();
    const noPrefix = b.args.filter((a, i) => a !== '--prefix' && b.args[i - 1] !== '--prefix');
    const r1 = run(b, ANSWERS, noPrefix);
    expect(r1.code).toBe(1);
    expect(r1.err).toContain('--dry-run needs --prefix');
    expect(r1.out).toBe('');
    const noDry = b.args.filter((a) => a !== '--dry-run');
    const r2 = run(b, ANSWERS, noDry);
    expect(r2.code).toBe(1);
    expect(r2.err).toContain('--prefix is for --dry-run');
    expect(r2.out).toBe('');
  });

  test.skipIf(process.getuid!() === 0)('without --dry-run it refuses unless it is root', () => {
    const b = box();
    const noDry = b.args.filter((a, i) => a !== '--dry-run' && a !== '--prefix' && b.args[i - 1] !== '--prefix');
    const r = run(b, ANSWERS, noDry);
    expect(r.code).toBe(1);
    expect(r.err).toContain('must run as root');
    expect(r.out).toBe('');
  });

  test('a misshapen project, user, url or id is refused before anything runs', () => {
    const b = box();
    const swap = (flag: string, v: string) => b.args.map((a, i) => (b.args[i - 1] === flag ? v : a));
    for (const [flag, v] of [['--project', 'Acme Shop'], ['--project', 'a'.repeat(21)], ['--session-user', 'x; rm -rf /'], ['--target-url', 'http://example.test/x.git'], ['--app-id', '12 3']] as const) {
      const r = run(b, ANSWERS, swap(flag, v));
      expect(r.code, `${flag} ${v}`).toBe(1);
      expect(r.out).toBe('');
    }
  });
});

describe('the dry run', () => {
  test('prints the ten steps in order, and the commands of each in the order of the task', () => {
    const b = box();
    const r = run(b, ANSWERS);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    const marks = lines(r.out).filter((l) => l.startsWith('== step ')).map((l) => Number(/^== step (\d+):/.exec(l)![1]));
    expect(marks).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(r.out.indexOf('Is the guard')).toBeLessThan(r.out.indexOf('== step 2'));
    // step 2: both users, the guard's first
    const s2 = stepOf(r.out, 2).join('\n');
    expect(s2.indexOf(`/Users/${GUARD_USER} `)).toBeGreaterThan(-1);
    expect(s2.indexOf(`/Users/${GUARD_USER} `)).toBeLessThan(s2.indexOf(`/Users/${CHECK_USER} `));
    // 3 makes the folders; 4 the entries; 5 copies and hashes; 6 the key; 7 the App key and the delete; 8 the fetch; 9 line 0; 10 the daemon
    expect(stepOf(r.out, 3).some((c) => c.includes('/bin/mkdir ') && c.includes('/Library/Wideawake/acme-shop/outbox'))).toBe(true);
    expect(stepOf(r.out, 4).every((c) => c.includes('chmod +a'))).toBe(true);
    expect(r.out.split('== step 6')[0]!.split('== step 5')[1]).toMatch(/^pin [0-9a-f]{64} {2}\/Library\/Wideawake\/acme-shop\/pins\/pins\.json$/m);
    expect(stepOf(r.out, 6)[0]).toContain('ecparam -name prime256v1 -genkey');
    const s7 = stepOf(r.out, 7);
    expect(s7.findIndex((c) => c.includes('<app-key>'))).toBeGreaterThan(-1);
    expect(s7[s7.length - 1]).toBe("+ /bin/rm -f -- '<download>'");
    expect(stepOf(r.out, 8)[0]).toContain('<fetch_main>');
    expect(r.out).toContain(`main: ${MAIN}`);
    expect(stepOf(r.out, 9)[0]).toMatch(/--input-type=module -e .* -- \/Library\/Wideawake\/acme-shop\/guard \/private\/var\/db\/wideawake-guard\/acme-shop\/ledger\.jsonl /);
    expect(stepOf(r.out, 9)[0]).toContain(MAIN);
    expect(stepOf(r.out, 10).join('\n')).toMatch(/launchctl bootstrap system .*local\.wideawake\.guard\.acme-shop\.plist$/);
  });

  test('the hash typed for line 0 must be the fetched one', () => {
    const r = run(box(), `yes\n${DOWNLOAD}\n${APP_KEY}${'b'.repeat(40)}\n`);
    expect(r.code).toBe(1);
    expect(r.err).toContain('no answer');
    expect(r.out).not.toContain('== step 10');
  });

  test('both users get a hidden id below 500, no shell, and no admin line', () => {
    const r = run(box(), ANSWERS);
    const s2 = stepOf(r.out, 2).join('\n');
    const ids = [...s2.matchAll(/ UniqueID (\d+)$/gm)].map((m) => Number(m[1]));
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) {
      expect(id).toBeGreaterThanOrEqual(400);
      expect(id).toBeLessThan(500);
    }
    expect(s2.match(/UserShell \/usr\/bin\/false/g)).toHaveLength(2);
    expect(s2.match(/IsHidden 1/g)).toHaveLength(2);
    expect(s2.match(/Password '\*'/g)).toHaveLength(2);
    expect(s2).not.toMatch(/admin|dseditgroup|GroupMembership/);
  });

  test('step 4 gives the guard user the entries of design 6.1, on the path and on the listed files', () => {
    const b = box();
    const r = run(b, ANSWERS);
    const s4 = stepOf(r.out, 4);
    const at = (d: string) => join(b.prefix, d);
    const entry = (e: string, path: string) => s4.some((c) => c.endsWith(` ${path}`) && c.includes(`'user:${GUARD_USER} allow ${e}'`));
    for (const f of ['HEAD', 'config', 'refs/heads/main', 'packed-refs', 'info/grafts', 'objects/info/alternates']) expect(entry('read', at(`${REPO}/.git/${f}`)), f).toBe(true);
    expect(entry('list,search', at(`${REPO}/.git/refs/replace`))).toBe(true);
    for (const d of [`/Users/${OWNER}`, REPO, `${REPO}/.git`, `${REPO}/.git/refs/heads`, `${INBOX_ROOT}/${PROJECT}`]) expect(entry('search', at(d)), d).toBe(true);
    expect(r.out).toContain(`# absent, no entry: ${REPO}/.git/reftable`);
    // only the guard user, and never a write
    expect(s4.every((c) => c.includes(`'user:${GUARD_USER} allow `))).toBe(true);
    expect(s4.join('\n')).not.toMatch(/write|delete|append|admin|chown/);
  });

  test('the folders have the owners and modes of design 6.1', () => {
    const b = box();
    const r = run(b, ANSWERS);
    const s3 = stepOf(r.out, 3).join('\n');
    const at = (d: string) => join(b.prefix, d);
    expect(s3).toContain(`chown ${GUARD_USER}:${GUARD_USER} ${at('/Library/Wideawake/acme-shop/outbox')}`);
    // fix wave A, C2: the inbox gets the guard user and the sessions' group, mode 1730, through a descriptor, not chown and chmod
    expect(stepOf(r.out, 3).some((c) => c.includes("'<inbox owner>'") && c.includes(` -- ${at(INBOX)} `) && c.endsWith(' 1730'))).toBe(true);
    expect(modeOf(at(INBOX))).toBe(0o1730);
    expect(modeOf(at('/private/var/db/wideawake-guard/acme-shop'))).toBe(0o700);
    expect(modeOf(at('/Library/Wideawake/acme-shop/outbox'))).toBe(0o755);
    expect(modeOf(at('/Library/Wideawake/acme-shop/pins'))).toBe(0o555);
    expect(modeOf(at('/Library/Wideawake/acme-shop/guard'))).toBe(0o555);
  });

  test('the pins folder loads, with the public key copied in at 444 and a test key in place of the placeholder', () => {
    const b = box();
    expect(run(b, ANSWERS).code).toBe(0);
    const dir = join(realpathSync(b.prefix), 'Library/Wideawake', PROJECT, 'pins');
    expect(readdirSync(dir).sort()).toEqual(['check-runner', 'dashboard-keys.pem', 'guard-pub.pem', 'pins.json']);
    for (const f of readdirSync(dir)) expect(modeOf(join(dir, f)), f).toBe(0o444);
    expect(readFileSync(join(dir, 'guard-pub.pem'), 'utf8')).toContain('<signing-key public>');
    expect(() => loadPins(dir, { strict: false })).toThrow(/guard-pub\.pem/);
    const { publicKey } = testKeyPair();
    chmodSync(dir, 0o755);
    chmodSync(join(dir, 'guard-pub.pem'), 0o644);
    writeFileSync(join(dir, 'guard-pub.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
    const pins = loadPins(dir, { strict: false });
    expect(pins.project).toBe(PROJECT);
    expect(pins.repo).toBe(REPO);
    expect(pins.inbox).toBe(INBOX);
    expect(pins.outbox).toBe('/Library/Wideawake/acme-shop/outbox');
    expect(pins.work).toBe('/private/var/db/wideawake-guard/acme-shop/work');
    expect(pins.target).toEqual({ url: `https://example.test/acme/${PROJECT}.git`, mainRef: 'refs/heads/main', ledgerRef: 'refs/heads/guard/ledger', appId: '12345', installationId: '67890' });
    expect(pins.configBaseline).toEqual(['core\tbare = false']);
    expect(pins.repoIno).toBe(statSync(join(b.prefix, REPO)).ino);
    expect(pins.inboxIno).toBe(statSync(join(b.prefix, INBOX)).ino);
    expect(fingerprint(pins.guardPub)).toBe(fingerprint(publicKey));
  });

  test('the plist has UserName, an env -i program line, the pins, and no crash loop', () => {
    const b = box();
    expect(run(b, ANSWERS).code).toBe(0);
    const file = join(b.prefix, 'Library/LaunchDaemons', `local.wideawake.guard.${PROJECT}.plist`);
    expect(modeOf(file)).toBe(0o644);
    const j = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' });
    const p = JSON.parse(j.stdout) as Record<string, unknown>;
    expect(p.Label).toBe(`local.wideawake.guard.${PROJECT}`);
    expect(p.UserName).toBe(GUARD_USER);
    expect(p.WorkingDirectory).toBe('/');
    expect(p.ProgramArguments).toEqual([
      '/usr/bin/env', '-i', 'PATH=/usr/bin:/bin:/usr/sbin:/sbin', 'HOME=/private/var/db/wideawake-guard/acme-shop', NODE_PINNED,
      '/Library/Wideawake/acme-shop/guard/cli.ts', 'run', '--pins', '/Library/Wideawake/acme-shop/pins', '--key', '/private/var/db/wideawake-guard/acme-shop/guard-key.pem',
    ]);
    // KeepAlive restarts on failure only, with a throttle: never a bare true
    expect(p.KeepAlive).toEqual({ SuccessfulExit: false });
    expect(p.ThrottleInterval as number).toBeGreaterThanOrEqual(30);
  });

  test('nothing is written outside the prefix', () => {
    const b = box();
    const snap = () => [
      readdirSync(b.scratch).sort(), readdirSync(b.root).sort(),
      existsSync(`/Library/Wideawake/${PROJECT}`), existsSync(`/private/var/db/wideawake-guard/${PROJECT}`), existsSync(`/Library/LaunchDaemons/local.wideawake.guard.${PROJECT}.plist`), existsSync(`${INBOX_ROOT}/${PROJECT}`),
    ];
    const before = snap();
    expect(run(b, ANSWERS).code).toBe(0);
    expect(snap()).toEqual(before);
    expect(existsSync(DOWNLOAD)).toBe(false);
    expect(existsSync(join(b.prefix, DOWNLOAD)), 'the fixture download is not deleted in a dry run').toBe(true);
  });

  test('the App key never reaches a command line, the output or a file; it is read with read -rs and piped', () => {
    const b = box();
    const r = run(b, ANSWERS);
    expect(r.code).toBe(0);
    expect(r.out + r.err).not.toContain(SENTINEL);
    expect(r.out + r.err).not.toContain('PRIVATE KEY');
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.isFile() ? [join(d, e.name)] : []));
    for (const f of walk(b.root).filter((p) => !p.endsWith(DOWNLOAD))) expect(readFileSync(f, 'utf8'), f).not.toContain(SENTINEL);
    // the command that stores it names no key; it takes it on a pipe
    expect(cmds(r.out).filter((c) => c.includes('<app-key>'))).toEqual([`+ '<app-key>' '|' /usr/bin/sudo -u ${GUARD_USER} /usr/bin/tee /private/var/db/wideawake-guard/acme-shop/github-app.pem`]);
    expect(cmds(r.out).join('\n')).not.toMatch(/-----BEGIN/);
    // the signing key is made and stays in the guard's home: no command carries it
    expect(cmds(r.out).join('\n')).toMatch(/-genkey -noout -out \/private\/var\/db\/wideawake-guard\/acme-shop\/guard-key\.pem/);
    // static: read hidden; the variable is used only in its own check and on a pipe into tee
    const src = readFileSync(INSTALLER, 'utf8');
    expect(src).toContain('read -rs line');
    const uses = src.split('\n').filter((l) => /\$\{?appkey/.test(l)).map((l) => l.trim());
    const bare = uses.filter((l) => !l.startsWith('[[') && !l.startsWith('appkey+=') && !l.startsWith('if [['));
    expect(bare).toHaveLength(1);
    expect(bare[0]).toMatch(/^print -rn -- \$appkey \| \$SUDO -u \$GUARD_USER \$TEE \$GHOME\/github-app\.pem/);
  });
});

describe('later cases 1', () => {
  const STEP2_CMDS = /dscl|chmod \+a|sudo/;

  test('no pinned or made path goes through a symlink: /var is /private/var', () => {
    const b = box();
    const r = run(b, ANSWERS);
    expect(r.code).toBe(0);
    expect(r.out).not.toMatch(/(^|[^e])\/var\/(db|empty)/m);
    expect(readFileSync(join(b.prefix, 'Library/LaunchDaemons', `local.wideawake.guard.${PROJECT}.plist`), 'utf8')).toContain('/private/var/db/wideawake-guard/acme-shop');
    // the paths the guard uses, on the real file system: no ancestor that exists is a link
    for (const p of ['/Library/Wideawake/acme-shop/pins', '/private/var/db/wideawake-guard/acme-shop/work', '/Library/LaunchDaemons/x.plist', INBOX, '/private/var/empty']) {
      let cur = '';
      for (const seg of p.split('/').filter(Boolean)) {
        cur += `/${seg}`;
        if (!existsSync(cur)) break;
        expect(lstatSync(cur).isSymbolicLink(), cur).toBe(false);
      }
    }
    expect(r.out).toContain('NFSHomeDirectory /private/var/empty');
  });

  test('a second run is refused when a user, the guard home or the plist already exists', () => {
    for (const how of ['user', 'home', 'plist']) {
      const b = box();
      if (how === 'home') mkdirSync(join(b.prefix, 'private/var/db/wideawake-guard', PROJECT), { recursive: true });
      if (how === 'plist') {
        mkdirSync(join(b.prefix, 'Library/LaunchDaemons'), { recursive: true });
        writeFileSync(join(b.prefix, 'Library/LaunchDaemons', `local.wideawake.guard.${PROJECT}.plist`), 'x');
      }
      const r = run(b, ANSWERS, b.args, how === 'user' ? ['WIDEAWAKE_GUARD_DRYRUN_EXISTING=user'] : []);
      expect(r.code, how).toBe(1);
      expect(r.err, how).toContain('already installed');
      expect(r.err, how).toContain('a separate, deliberate act, not a second run of this installer');
      expect(cmds(r.out).join('\n'), how).not.toMatch(STEP2_CMDS);
    }
  });

  test('a bad download path is asked for again, and the download is deleted only after the key is stored and checked', () => {
    const b = box();
    const r = run(b, `yes\n/Users/owner/Downloads/nothing-here.pem\n${DOWNLOAD}\n${APP_KEY}${MAIN}\n`);
    expect(r.code).toBe(0);
    expect(r.out).toContain('no such file there; try again');
    expect(r.out + r.err).not.toContain('nothing-here');
    const s7 = stepOf(r.out, 7);
    const iTee = s7.findIndex((c) => c.includes('/usr/bin/tee'));
    const iCheck = s7.findIndex((c) => c.includes('pkey -in'));
    const iRm = s7.findIndex((c) => c.includes('/bin/rm -f'));
    expect(iTee).toBeGreaterThan(-1);
    expect(iCheck).toBeGreaterThan(iTee);
    expect(iRm).toBeGreaterThan(iCheck);
  });

  test('a key that is not the downloaded one is refused before anything is made', () => {
    const b = box();
    const other = APP_KEY.replace(SENTINEL, 'SOMETHING-ELSE');
    const r = run(b, `yes\n${DOWNLOAD}\n${other}${MAIN}\n`);
    expect(r.code).toBe(1);
    expect(r.err).toContain('does not match the downloaded file');
    expect(r.out).not.toContain('== step 2');
    expect(r.out + r.err).not.toContain('SOMETHING-ELSE');
  });

  test('a wrong line 0 hash is asked for again, and the right one then goes through', () => {
    const r = run(box(), `yes\n${DOWNLOAD}\n${APP_KEY}${'b'.repeat(40)}\n${MAIN}\n`);
    expect(r.code).toBe(0);
    expect(r.out).toContain('that is not the hash of the main that was fetched; try again');
    expect(r.out).toContain('== step 10');
  });

  test('cd / is printed before step 2', () => {
    const r = run(box(), ANSWERS);
    const i = r.out.indexOf('+ cd /\n');
    expect(i).toBeGreaterThan(-1);
    expect(i).toBeLessThan(r.out.indexOf('== step 2'));
  });

  test('a failed directory-service listing stops the installer before anything is made', () => {
    const r = run(box(), ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_DSCL_FAIL=1']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('directory service');
    expect(cmds(r.out).join('\n')).not.toMatch(STEP2_CMDS);
  });

  test('the Homebrew prefix: a node outside it, or a prefix writable by others, is refused', () => {
    const b = box();
    const bad = join(b.prefix, 'opt/homebrew/lib');
    mkdirSync(bad);
    const f = join(bad, 'thing');
    writeFileSync(f, 'x');
    chmodSync(f, 0o666);
    const r = run(b, ANSWERS);
    expect(r.code).toBe(1);
    expect(r.err).toContain("Homebrew's prefix");
    expect(r.err).toContain('/opt/homebrew/lib/thing');
    expect(cmds(r.out).join('\n')).not.toMatch(STEP2_CMDS);
    chmodSync(f, 0o644);
    expect(run(b, ANSWERS).code).toBe(0);
    const away = b.args.map((a) => (a === NODE_PINNED ? '/opt/elsewhere/node' : a));
    mkdirSync(join(b.prefix, 'opt/elsewhere'), { recursive: true });
    writeFileSync(join(b.prefix, 'opt/elsewhere/node'), '#!/bin/sh\n', { mode: 0o755 });
    expect(run(box(), ANSWERS, away).code).toBe(1);
  });

  test('the developer-tools link must be root-owned', () => {
    const b = box();
    const r = run(b, ANSWERS, b.args, ['WIDEAWAKE_GUARD_DRYRUN_ROOT_UID=0']);
    if (process.getuid!() !== 0) {
      expect(r.code).toBe(1);
      expect(r.err).toContain('developer-tools link');
    }
  });

  test('git keeps the guard read access to files it rewrites: an inheriting read entry on .git and refs/heads', () => {
    const b = box();
    const r = run(b, ANSWERS);
    const s4 = stepOf(r.out, 4);
    for (const d of [`${REPO}/.git`, `${REPO}/.git/refs/heads`]) {
      expect(s4.some((c) => c.endsWith(` ${join(b.prefix, d)}`) && c.includes(`'user:${GUARD_USER} allow read,file_inherit,only_inherit'`)), d).toBe(true);
    }
  });
});

describe('the accounts it makes', () => {
  test('the guard and check accounts carry the current name', () => {
    const r = run(box(), ANSWERS);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`/Users/${GUARD_USER} RealName 'Wideawake guard (${PROJECT})'`);
    expect(r.out).toContain(`/Users/${CHECK_USER} RealName 'Wideawake check (${PROJECT})'`);
  });
});

/** A stand-in for dscl with its records in a folder: /<Users|Groups>/<name>/<key>. A file `fail` holds the exit code and text every look-up fails with; `stop-at` the one key it refuses to write; `appear` a user that appears as the group is made. */
function directory() {
  const root = makeTmp('guard-install-dscl');
  const db = join(root, 'db');
  for (const d of ['Users', 'Groups']) mkdirSync(join(db, d), { recursive: true });
  const dscl = join(root, 'dscl');
  writeFileSync(dscl, `#!/bin/sh
db='${db}'; verb=$2; rec=$db$3; key=$4
case $verb in
  -read)
    [ ! -e "$db/fail" ] || { read -r code text < "$db/fail"; echo "$text" >&2; exit "$code"; }
    [ -d "$rec" ] || { echo '<dscl_cmd> DS Error: -14136 (eDSRecordNotFound)' >&2; exit 56; }
    [ -n "$key" ] || { ls "$rec"; exit 0; }
    [ -f "$rec/$key" ] || { echo "No such key: $key" >&2; exit 0; }
    case $(cat "$rec/$key") in *' '*) printf '%s:\\n %s\\n' "$key" "$(cat "$rec/$key")" ;; *) echo "$key: $(cat "$rec/$key")" ;; esac ;;
  -create)
    [ -z "$key" ] || [ ! -f "$db/stop-at" ] || [ "$(cat "$db/stop-at")" != "$key" ] || exit 1
    case $3 in /Groups/*) [ ! -f "$db/appear" ] || { mkdir -p "$db/Users/$(cat "$db/appear")"; rm "$db/appear"; } ;; esac
    mkdir -p "$rec"; [ -z "$key" ] || printf %s "$5" > "$rec/$key" ;;
  -delete) rm -r "$rec" ;;
  -list) for r in "$rec"/*; do [ ! -f "$r/$key" ] || echo "\${r##*/}   $(cat "$r/$key")"; done ;;
esac
`, { mode: 0o755 });
  const put = (kind: 'Users' | 'Groups', name: string, keys: Record<string, string>) => {
    mkdirSync(join(db, kind, name), { recursive: true });
    for (const [k, v] of Object.entries(keys)) writeFileSync(join(db, kind, name, k), v);
  };
  const dump = () => Object.fromEntries((['Users', 'Groups'] as const).flatMap((kind) => readdirSync(join(db, kind)).map((n) =>
    [`${kind}/${n}`, Object.fromEntries(readdirSync(join(db, kind, n)).map((k) => [k, readFileSync(join(db, kind, n, k), 'utf8')]))])));
  const flag = (name: 'fail' | 'stop-at' | 'appear', text: string) => writeFileSync(join(db, name), text);
  /** The installer's own functions, run for real against the stand-in, at step 2. */
  const call = (code: string, ...args: string[]) => {
    const r = spawnSync('/bin/zsh', ['-f', '-c', `source ${INSTALLER}; typeset -f`], { encoding: 'utf8' });
    const head = `emulate -LR zsh; setopt no_unset pipe_fail extendedglob
integer DRY=0 STAGE=2 INPUT_PHASE=0 UNDO_FROM=2 RECOVER=0
typeset -a ACL_DONE MADE MADE_SESS MADE_USERS MADE_GROUPS; typeset -A made_set
PFX= PROJECT=${PROJECT} SESSION_USER=${OWNER} DSCL=${dscl} ID=/bin/echo GUARD_USER=${GUARD_USER}`;
    const m = spawnSync('/bin/zsh', ['-f', '-c', `${r.stdout}\n${head}\n${code}`, 'call', ...args], { encoding: 'utf8' });
    return { code: m.status, out: m.stdout, err: m.stderr, undo: lines(m.stdout).filter((l) => /^undo: .*dscl/.test(l)).map((l) => l.slice('undo: '.length)) };
  };
  const make = (user: string, id: string) => call('make_user "$@"\nundo_list', user, id, '/private/var/empty', 'Wideawake guard');
  const paste = (cmds: string[], shell = '/bin/sh') => spawnSync(shell, ['-c', cmds.join('\n')], { encoding: 'utf8' });
  return { put, dump, flag, call, make, paste };
}

describe('an account of that name that this run did not make', () => {
  const THEIRS = { UniqueID: '612', RealName: 'Somebody else', UserShell: '/bin/zsh' };

  test('one that appears after the check at the start stops the run in step 2, before any command on it', () => {
    const r = run(box(), ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_EXISTING=late']);
    expect(r.out).toContain('== step 2');
    expect(r.code).toBe(1);
    expect(r.err).toContain('refused: ');
    expect(cmds(r.out).filter((c) => c.includes('dscl'))).toEqual([]);
    expect(r.out).not.toContain('-delete');
  });

  test('the ids in use are read again in step 2, so an id taken since the start is not given out twice', () => {
    const r = run(box(), ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_DSCL_FAIL=late']);
    expect(r.out).toContain('== step 2');
    expect(r.code).toBe(1);
    expect(r.err).toContain('could not read the user and group ids');
    expect(cmds(r.out).filter((c) => c.includes('dscl'))).toEqual([]);
  });

  test.each(['Users', 'Groups'] as const)('it is left untouched, and no undo line deletes it (%s)', (kind) => {
    const d = directory();
    d.put(kind, GUARD_USER, THEIRS);
    const before = d.dump();
    const m = d.make(GUARD_USER, '499');
    expect(m.code).toBe(1);
    expect(m.err).toContain(`/${kind}/${GUARD_USER}`);
    expect(d.dump()).toEqual(before);
    d.paste(m.undo);
    expect(d.dump()).toEqual(before);
  });

  test('a user that appears while the group is made is left untouched', () => {
    const d = directory();
    d.flag('appear', GUARD_USER);
    const m = d.make(GUARD_USER, '499');
    expect(m.code).toBe(1);
    expect(d.dump()[`Users/${GUARD_USER}`]).toEqual({});
    d.paste(m.undo);
    expect(d.dump()).toEqual({ [`Users/${GUARD_USER}`]: {} });
  });

  test('the two ids are picked from the lists as they are then, a negative id among them', () => {
    const d = directory();
    d.put('Users', 'nobody', { UniqueID: '-2' });
    d.put('Groups', 'nogroup', { PrimaryGroupID: '-1' });
    d.put('Users', 'taken', { UniqueID: '499' });
    d.put('Groups', 'also-taken', { PrimaryGroupID: '497' });
    const r = d.call('integer guard_id check_id; typeset -a used; used=(498); pick_ids; print -r -- "$guard_id $check_id"');
    expect(r.err).toBe('');
    expect(r.out).toBe('498 496\n');
  });

  test.each(['1 Operation failed with error: eServerError', '56 Operation failed with error: eServerError', '1 <dscl_cmd> DS Error: -14136 (eDSRecordNotFound)'])('a look-up that fails is not taken as "no such account": exit %s', (how) => {
    const d = directory();
    d.flag('fail', how);
    const m = d.make(GUARD_USER, '499');
    expect(m.code).toBe(1);
    expect(d.dump()).toEqual({});
  });
});

describe('the undo lines for the accounts', () => {
  test.each(['/bin/sh', '/bin/zsh'])('they delete the user and the group this run made, pasted into %s', (shell) => {
    const d = directory();
    const m = d.make(GUARD_USER, '499');
    expect(m.code, m.err).toBe(0);
    expect(d.dump()[`Users/${GUARD_USER}`]).toMatchObject({ UniqueID: '499', PrimaryGroupID: '499', RealName: `Wideawake guard (${PROJECT})` });
    expect(m.undo).toHaveLength(2);
    d.paste(m.undo, shell);
    expect(d.dump()).toEqual({});
  });

  test.each(['/bin/sh', '/bin/zsh'])('they delete nothing when the name now belongs to another account, pasted into %s', (shell) => {
    const d = directory();
    const m = d.make(GUARD_USER, '499');
    d.put('Users', GUARD_USER, { UniqueID: '4990' });
    d.put('Groups', GUARD_USER, { PrimaryGroupID: '49' });
    const before = d.dump();
    const p = d.paste(m.undo, shell);
    expect(d.dump()).toEqual(before);
    expect(p.stdout).toContain('not deleted');
  });

  test.each([['UniqueID', 'Users'], ['PrimaryGroupID', 'Groups']] as const)('a run that stopped before the %s was given deletes nothing of that name', (key, kind) => {
    const d = directory();
    d.flag('stop-at', key);
    const m = d.make(GUARD_USER, '499');
    expect(m.code).toBe(1);
    d.paste(m.undo);
    expect(Object.keys(d.dump())).toEqual([`${kind}/${GUARD_USER}`]);
  });

  test('they delete nothing when the look-up fails', () => {
    const d = directory();
    const m = d.make(GUARD_USER, '499');
    d.flag('fail', '1 Operation failed with error: eServerError');
    const before = d.dump();
    expect(m.undo).toHaveLength(2);
    d.paste(m.undo);
    expect(d.dump()).toEqual(before);
  });
});

describe('later cases 2', () => {
  const STEP2 = /dscl|chmod \+a|sudo/;
  const me = userInfo().username;

  test.skipIf(!/^[a-z_][a-z0-9_.-]{0,31}$/.test(me))('Homebrew: a file owned by the sessions account is refused, though no mode bit is open', () => {
    const b = box();
    const args = b.args.map((a, i) => (b.args[i - 1] === '--session-user' ? me : a));
    const r = run(b, ANSWERS, args);
    expect(r.code).toBe(1);
    expect(r.err).toContain("under Homebrew's prefix");
    expect(r.err).toContain('is owned or writable by the sessions');
    expect(r.out).not.toContain('== step 2');
  });

  test.skipIf(process.getuid!() === 0)('Homebrew: a folder find cannot read is a refusal, not a pass', () => {
    const b = box();
    const dir = join(b.prefix, 'opt/homebrew/locked');
    mkdirSync(dir);
    writeFileSync(join(dir, 'f'), 'x');
    chmodSync(dir, 0o000);
    try {
      const r = run(b, ANSWERS);
      expect(r.code).toBe(1);
      expect(r.err).toContain('could not read all of');
    } finally {
      chmodSync(dir, 0o755);
    }
  });

  test('the key paste: a leading blank line is skipped', () => {
    const r = run(box(), `yes\n${DOWNLOAD}\n\n   \n${APP_KEY}${MAIN}\n`);
    expect(r.code).toBe(0);
    expect(r.out + r.err).not.toContain(SENTINEL);
  });

  test('a paste without a BEGIN line is refused before step 2, and nothing of it is printed', () => {
    const r = run(box(), `yes\n${DOWNLOAD}\nnot a key at all\n${SENTINEL}\n${MAIN}\n`);
    expect(r.code).toBe(1);
    expect(r.err).toContain('not a private key');
    expect(r.out).not.toContain('== step 2');
    expect(r.out + r.err).not.toContain(SENTINEL);
    expect(r.out + r.err).not.toContain('not a key at all');
    expect(r.out + r.err).not.toContain('undo:');
  });

  test('a key pasted at the path prompt is never taken as a path, never echoed, and stops before step 2', () => {
    const r = run(box(), `yes\n${APP_KEY}`);
    expect(r.code).toBe(1);
    expect(r.out).not.toContain('== step 2');
    expect(r.out + r.err).not.toContain(SENTINEL);
    expect(r.out + r.err).not.toContain('PRIVATE KEY');
  });

  test('a failure after step 4 prints the commands that undo what was done; after step 10 it includes the daemon', () => {
    const r = run(box(), ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']);
    expect(r.code).toBe(1);
    const undo = lines(r.out).filter((l) => l.startsWith('undo: '));
    const text = undo.join('\n');
    expect(text).toContain(`dscl . -delete /Users/${GUARD_USER}`);
    expect(text).toContain(`dscl . -delete /Users/${CHECK_USER}`);
    expect(text).toMatch(/\/Library' \] && \/bin\/rm -rf -- '\.\/Wideawake' \)/);
    expect(text).toMatch(/\/private\/var\/db' \] && \/bin\/rm -rf -- '\.\/wideawake-guard' \)/);
    expect(text).toContain(`'user:${GUARD_USER} allow read,file_inherit,only_inherit'`);
    expect(text).not.toContain('bootout');
    const r10 = run(box(), ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=10']);
    expect(r10.out).toContain(`launchctl bootout system/local.wideawake.guard.${PROJECT}`);
    const r8 = run(box(), ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=8']);
    expect(r8.out).toContain('undo: ');
  });

  test('no developer-tools link: the fallback developer folder must be root-owned and closed', () => {
    const nolink = () => {
      const x = box();
      unlinkSync(join(x.prefix, 'private/var/db/xcode_select_link'));
      return x;
    };
    expect(run(nolink(), ANSWERS).code, 'a closed fallback folder passes').toBe(0);
    const b = nolink();
    chmodSync(join(b.prefix, 'Library/Developer/CommandLineTools'), 0o777);
    const open = run(b, ANSWERS);
    expect(open.code).toBe(1);
    expect(open.err).toContain('xcode-select --switch');
    if (process.getuid!() !== 0) {
      const x = nolink();
      const notRoot = run(x, ANSWERS, x.args, ['WIDEAWAKE_GUARD_DRYRUN_ROOT_UID=0']);
      expect(notRoot.code).toBe(1);
      expect(notRoot.err).toContain('xcode-select --switch');
    }
    const b2 = nolink();
    rmSync(join(b2.prefix, 'Library/Developer'), { recursive: true });
    const none = run(b2, ANSWERS);
    expect(none.code).toBe(1);
    expect(none.err).toContain('no developer folder');
  });

  test('the root fingerprint call in step 6 runs under env -i with a fixed PATH', () => {
    const src = readFileSync(INSTALLER, 'utf8');
    const l = src.split('\n').filter((x) => x.includes('pkey -pubin'));
    expect(l).toHaveLength(1);
    expect(l[0]).toContain('$ENV -i PATH=$SAFE_PATH $OPENSSL pkey -pubin');
  });

  test('fetch_main, with stub curl and plutil and a file:// repository, keeps the token out of argv and output, prints the hash, and fails when curl fails', () => {
    const root = makeTmp('guard-install-fetch');
    const TOKEN = 'STUB-INSTALLATION-TOKEN-777';
    const stubs = join(root, 'stubs');
    mkdirSync(stubs);
    const log = join(root, 'argv.log');
    const stub = (name: string, body: string) => writeFileSync(join(stubs, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    stub('curl', `echo "curl $*" >> '${log}'; cat > '${log}.stdin'; [ -n "$STUB_CURL_FAIL" ] && exit 22; echo '{"token":"${TOKEN}"}'`);
    stub('plutil', `echo "plutil $*" >> '${log}'; cat > /dev/null; echo '${TOKEN}'`);
    stub('git', `echo "git $*" >> '${log}'; exec /usr/bin/git "$@"`);
    const src = join(root, 'src');
    const git = (...a: string[]) => spawnSync('/usr/bin/git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...a], { cwd: src, encoding: 'utf8' });
    mkdirSync(src);
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'x');
    const head = git('rev-parse', 'main').stdout.trim();
    expect(head).toMatch(/^[0-9a-f]{40}$/);
    const keyFile = join(root, 'app.pem');
    writeFileSync(keyFile, generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }), { mode: 0o600 });
    const body = spawnSync('/bin/zsh', ['-f', '-c', `source ${INSTALLER}; typeset -f fetch_main`], { encoding: 'utf8' }).stdout;
    expect(body).toContain('fetch_main');
    const call = (extra: string[], repo: string) =>
      spawnSync('/usr/bin/env', ['-i', `PATH=${stubs}:/usr/bin:/bin`, `HOME=${root}`, 'GIT_CONFIG_NOSYSTEM=1', 'GIT_CONFIG_GLOBAL=/dev/null', ...DEV_LINES, ...extra, '/bin/zsh', '-f', '-c', `${body}; fetch_main "$@"`, 'fetch', `file://${src}`, '12345', '67890', keyFile, repo], { encoding: 'utf8', timeout: 60_000 });
    const ok = call([], join(root, 'guard.git'));
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toBe(`${head}\n`);
    const seen = readFileSync(log, 'utf8');
    const b64 = Buffer.from(`x-access-token:${TOKEN}`).toString('base64');
    for (const text of [seen, ok.stdout, ok.stderr]) {
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain(b64);
    }
    expect(seen).toContain('curl -q -sS --fail');
    expect(readFileSync(`${log}.stdin`, 'utf8')).toContain('Authorization: Bearer ');
    const bad = call(['STUB_CURL_FAIL=1'], join(root, 'other.git'));
    expect(bad.status).not.toBe(0);
    expect(bad.stdout).toBe('');
  });
});

describe('later cases 3', () => {
  const instArgs = (b: Box) => b.args;
  /** Runs the installer, then `cat` on the same input: whatever cat prints was left unread. */
  const leftover = (b: Box, input: string) => {
    const r = spawnSync('/bin/sh', ['-c', '/usr/bin/env -i PATH=/usr/bin:/bin "$@" >/dev/null 2>&1; /bin/cat', 'sh', '/bin/zsh', '-f', b.installer, ...instArgs(b)], { encoding: 'utf8', input, timeout: 60_000 });
    return r.stdout;
  };

  test('a refused paste leaves nothing of the key on the input', () => {
    // a key pasted at the path prompt, then a marker
    expect(leftover(box(), `yes\n${APP_KEY}${APP_KEY}${APP_KEY}MARKER-AFTER\n`)).toBe('');
    // a paste whose first line is not BEGIN, then the rest and a hash
    expect(leftover(box(), `yes\n${DOWNLOAD}\nnot a key\n${SENTINEL}\n-----END RSA PRIVATE KEY-----\n${MAIN}\nMARKER-AFTER\n`)).toBe('');
    // a wrong yes
    expect(leftover(box(), `no\n${SENTINEL}\n`)).toBe('');
  });

  test('with no link and both developer folders present, a folder that is open in either is refused', () => {
    const both = () => {
      const x = box();
      unlinkSync(join(x.prefix, 'private/var/db/xcode_select_link'));
      mkdirSync(join(x.prefix, 'Applications/Xcode.app/Contents/Developer'), { recursive: true });
      return x;
    };
    expect(run(both(), ANSWERS).code, 'both closed passes').toBe(0);
    const b = both();
    chmodSync(join(b.prefix, 'Applications/Xcode.app/Contents/Developer'), 0o777);
    const r = run(b, ANSWERS);
    expect(r.code).toBe(1);
    expect(r.err).toContain('Applications/Xcode.app/Contents/Developer');
    expect(r.err).toContain('xcode-select --switch');
    expect(r.out).not.toContain('== step 2');
  });

  test('the undo list removes only the folders this run made, and checks for links first', () => {
    const b = box();
    mkdirSync(join(b.prefix, 'Library/Wideawake'), { recursive: true });
    mkdirSync(join(b.prefix, INBOX_ROOT), { recursive: true });
    const r = run(b, ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']);
    const rootRm = lines(r.out).filter((l) => l.startsWith('undo: ') && l.includes('rm -rf'));
    const sess = lines(r.out).filter((l) => l.startsWith('undo as yourself: '));
    const removes = (parent: string, name: string) => `cd -P -- '${join(b.prefix, parent)}' && [ "$(pwd -P)" = '${join(b.prefix, parent)}' ] && /bin/rm -rf -- './${name}' )`;
    // the existing Library/Wideawake and inbox root are never removed; the project folders made under them are
    expect(rootRm.join('\n')).not.toContain(removes('Library', 'Wideawake'));
    expect(rootRm.join('\n')).toContain(removes('Library/Wideawake', PROJECT));
    expect(rootRm.join('\n')).toContain(removes('private/var/db', 'wideawake-guard'));
    expect(sess).toEqual([`undo as yourself: rm -rf -- '${join(b.prefix, INBOX_ROOT, PROJECT)}'`]);
    expect(r.out).not.toMatch(/rm -rf -- .*Users\/owner(?![/\w.-])/);
    const fresh = run(box(), ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']);
    expect(lines(fresh.out).filter((l) => l.startsWith('undo: ') && l.includes('rm -rf')).join('\n')).toContain("/bin/rm -rf -- './Wideawake' )");
  });

  test('a group this run did not make is never deleted, and an existing group blocks a run', () => {
    const r2 = run(box(), ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=2']);
    expect(r2.code).toBe(1);
    expect(r2.out).not.toContain('dscl . -delete');
    const g = run(box(), ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_EXISTING=group']);
    expect(g.code).toBe(1);
    expect(g.err).toContain('already installed');
  });

  test('the undo list says a new App key is needed once step 7 has begun, not before', () => {
    expect(run(box(), ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=8']).out).toContain('make a new App key at GitHub');
    expect(run(box(), ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=6']).out).not.toContain('new App key');
  });

  test('the download path is never printed', () => {
    const r = run(box(), ANSWERS);
    expect(r.code).toBe(0);
    expect(r.out + r.err).not.toContain('acme-shop-app.private-key');
    expect(r.out + r.err).not.toContain('Downloads');
  });

  test('an empty line does not use up a try, at the path prompt or the hash prompt', () => {
    const blanks = '\n'.repeat(8);
    const r = run(box(), `yes\n${blanks}${DOWNLOAD}\n${APP_KEY}${blanks}${MAIN}\n`);
    expect(r.code, r.err).toBe(0);
  });

  test('a .git/config that is a link is refused before step 2', () => {
    const b = box();
    const cfg = join(b.prefix, REPO, '.git/config');
    unlinkSync(cfg);
    symlinkSync(join(b.scratch, 'elsewhere'), cfg);
    const r = run(b, ANSWERS);
    expect(r.code).toBe(1);
    expect(r.err).toContain('.git/config');
    expect(r.out).not.toContain('== step 2');
  });

  test('a TERM during the run prints the undo list', async () => {
    const b = box();
    const child = spawn('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin:/usr/sbin:/sbin', `TMPDIR=${b.scratch}`, `HOME=${b.root}`, ...DEV_LINES, '/bin/zsh', '-f', b.installer, ...b.args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => {
      out += d;
      if (out.includes('Type the hash of main')) child.kill('SIGTERM');
    });
    child.stderr.on('data', (d) => (err += d));
    child.stdin.write(`yes\n${DOWNLOAD}\n${APP_KEY}`);
    const code = await new Promise<number | null>((res) => child.on('close', res));
    expect(code).not.toBe(0);
    expect(err).toContain('terminated');
    expect(out).toContain('undo: ');
    expect(out).toContain('make a new App key at GitHub');
  });
});

describe('the parts that a dry run only prints', () => {
  test('pick_uid takes the highest free id between 499 and 400', () => {
    const f = (...used: string[]) => spawnSync('/bin/zsh', ['-f', '-c', `source ${INSTALLER}; pick_uid ${used.join(' ')}`], { encoding: 'utf8' });
    expect(f().stdout).toBe('499\n');
    expect(f('499', '498', '300').stdout).toBe('497\n');
    expect(f(...Array.from({ length: 100 }, (_, i) => String(400 + i))).status).toBe(1);
  });

  test('the line 0 program writes a valid install line, with the guard own code', () => {
    const root = makeTmp('guard-install-line0');
    const { privateKey, publicKey } = testKeyPair();
    const keyFile = join(root, 'k.pem');
    writeFileSync(keyFile, privateKey.export({ type: 'sec1', format: 'pem' }), { mode: 0o600 });
    const js = /readonly LINE0_JS='([^']*)'/.exec(readFileSync(INSTALLER, 'utf8'))![1]!;
    const ledger = join(root, 'ledger.jsonl');
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', js, '--', GUARD_SRC, ledger, keyFile, PROJECT, MAIN, '1700000000000'], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const chain = readChain(ledger, [publicKey]);
    expect(chain.ok).toBe(true);
    if (chain.ok) expect(chain.lines).toEqual([{ seq: 0, prev: GENESIS_PREV, project: PROJECT, kind: 'install', old: '', new: MAIN, ids: [], time: 1700000000000 }]);
  });
});

describe('later cases 4', () => {
  const rootBlock = (out: string) => lines(out).filter((l) => l.startsWith('undo: '));
  const sessBlock = (out: string) => lines(out).filter((l) => l.startsWith('undo as yourself: ')).map((l) => l.slice('undo as yourself: '.length));
  const rootRm = (out: string) => rootBlock(out).filter((l) => /\brm -rf\b/.test(l));

  test('root undo names no path on the sessions\' side: only its ACL entries touch the sessions\' home', () => {
    const r = run(box(), ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']);
    expect(r.code).toBe(1);
    const root = rootBlock(r.out);
    expect(root.length).toBeGreaterThan(0);
    for (const l of root.filter((x) => !x.includes(' -a '))) expect(l, l).not.toContain(`/Users/${OWNER}`);
    for (const l of rootRm(r.out)) expect(l, l).not.toContain(`/Users/${OWNER}`);
  });

  test('the sessions\' block holds exactly the sessions-side folders this run made, as plain rm lines', () => {
    const q = (p: string) => `rm -rf -- '${p}'`;
    // nothing of the inbox chain existed: the top-most made is the folder under the sessions' home
    const b1 = box();
    const r1 = run(b1, ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']);
    expect(r1.out).toContain('run as yourself, not as root');
    expect(sessBlock(r1.out)).toEqual([q(join(b1.prefix, `/Users/${OWNER}/Shared`))]);
    // the inbox root existed
    const b2 = box();
    mkdirSync(join(b2.prefix, INBOX_ROOT), { recursive: true });
    expect(sessBlock(run(b2, ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']).out)).toEqual([q(join(b2.prefix, `${INBOX_ROOT}/${PROJECT}`))]);
    // only the inbox itself was made
    const b3 = box();
    mkdirSync(join(b3.prefix, INBOX_ROOT, PROJECT), { recursive: true });
    expect(sessBlock(run(b3, ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']).out)).toEqual([q(join(b3.prefix, INBOX))]);
    // before step 3 nothing was made, so there is no such block
    const r4 = run(box(), ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=3']);
    expect(r4.out).not.toContain('run as yourself');
    expect(sessBlock(r4.out)).toEqual([]);
  });

  test('a root-side folder is removed by name from its parent, after a cd -P and a pwd -P check', () => {
    const b = box();
    const r = run(b, ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']);
    const rm = rootRm(r.out);
    const form = (parent: string, name: string) => `undo: ( cd -P -- '${parent}' && [ "$(pwd -P)" = '${parent}' ] && /bin/rm -rf -- './${name}' )`;
    expect(rm).toContain(form(join(b.prefix, '/Library'), 'Wideawake'));
    expect(rm).toContain(form(join(b.prefix, '/private/var/db'), 'wideawake-guard'));
    for (const l of rm) expect(l, l).toMatch(/^undo: \( cd -P -- '[^']+' && \[ "\$\(pwd -P\)" = '[^']+' \] && \/bin\/rm -rf -- '\.\/[^/']+' \)$/);
  });

  test('the root-side removal line works on a physical path, and refuses when the parent has become a link', () => {
    const b = box();
    const real = realpathSync(b.prefix);
    const args = b.args.map((a, i) => (b.args[i - 1] === '--prefix' ? real : a));
    const r = run(b, ANSWERS, args, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']);
    const line = rootRm(r.out).find((l) => l.includes("'./Wideawake'"));
    expect(line, r.out).toBeDefined();
    const cmd = line!.slice('undo: '.length);
    // the parent swapped for a link: refused, nothing removed
    const lib = join(real, 'Library');
    const moved = join(real, 'Library-moved');
    spawnSync('/bin/mv', [lib, moved]);
    symlinkSync(moved, lib);
    const bad = spawnSync('/bin/sh', ['-c', cmd], { encoding: 'utf8' });
    expect(bad.status).not.toBe(0);
    expect(existsSync(join(moved, 'Wideawake', PROJECT))).toBe(true);
    // put back: it removes the folder
    unlinkSync(lib);
    spawnSync('/bin/mv', [moved, lib]);
    const ok = spawnSync('/bin/sh', ['-c', cmd], { encoding: 'utf8' });
    expect(ok.status, ok.stderr).toBe(0);
    expect(existsSync(join(lib, 'Wideawake'))).toBe(false);
    expect(existsSync(join(lib, 'Developer/CommandLineTools'))).toBe(true);
  });

  test('a bad or incomplete option prints the usage and exits 2', () => {
    const b = box();
    for (const args of [[...b.args, '--bogus'], [...b.args, '--project'], [...b.args, 'stray']]) {
      const r = run(b, ANSWERS, args);
      expect(r.code, args.at(-1)).toBe(2);
      expect(r.err).toContain('usage: guard-install');
      expect(r.out).toBe('');
    }
  });

  test('the pins program refuses a .git/config that is a pipe, at once, without blocking', () => {
    const root = makeTmp('guard-install-pins');
    const repo = '/r';
    mkdirSync(join(root, repo, '.git'), { recursive: true });
    mkdirSync(join(root, 'inbox'));
    const fifo = spawnSync('/usr/bin/mkfifo', [join(root, repo, '.git/config')]);
    expect(fifo.status).toBe(0);
    const js = /readonly PINS_JS='([^']*)'/.exec(readFileSync(INSTALLER, 'utf8'))![1]!;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', js, '--', root, PROJECT, repo, '/inbox', '/o', '/w', 'https://example.test/x.git', '1', '2', join(root, 'pins.json')], { encoding: 'utf8', timeout: 5_000 });
    expect(r.signal, 'it blocked on the pipe').toBeNull();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('not a plain file');
    expect(existsSync(join(root, 'pins.json'))).toBe(false);
  });
});

describe('fix wave A: staged code, the inbox, recovery', () => {
  const swap = (args: string[], flag: string, v: string) => args.map((a, i) => (args[i - 1] === flag ? v : a));
  const without = (args: string[], flag: string) => args.filter((a, i) => a !== flag && args[i - 1] !== flag);
  const pm = (installer: string, extra: string[] = []) => spawnSync('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin', '/bin/zsh', '-f', installer, '--print-manifest', ...extra], { encoding: 'utf8', timeout: 30_000 });

  test('C1: refused with no --expect, or a wrong one, before anything is asked', () => {
    const b = box();
    const none = run(b, ANSWERS, without(b.args, '--expect'));
    expect(none.code).toBe(1);
    expect(none.err).toContain('--expect');
    expect(none.out).toBe('');
    const wrong = run(b, ANSWERS, swap(b.args, '--expect', 'f'.repeat(64)));
    expect(wrong.code).toBe(1);
    expect(wrong.err).toContain('does not match --expect');
    expect(wrong.err).toContain(manifestOf(b.stage));
    expect(wrong.out).not.toContain('Is the guard');
    expect(cmds(wrong.out)).toEqual([]);
    const shape = run(b, ANSWERS, swap(b.args, '--expect', 'xyz'));
    expect(shape.code).toBe(1);
    expect(shape.out).toBe('');
  });

  test('C1: refused when the installer, the guard tree or a given file sits where the sessions can write', () => {
    // the worktree itself: not under a root-owned chain (in a dry run: not under the prefix)
    const b0 = box();
    const wt = spawnSync('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin', `TMPDIR=${b0.scratch}`, '/bin/zsh', '-f', INSTALLER, ...swap(b0.args, '--expect', manifestOf(join(here, '..', '..')))], { encoding: 'utf8', input: ANSWERS, timeout: 60_000 });
    expect(wt.status).toBe(1);
    expect(wt.stderr).toContain('root-owned');
    expect(wt.stdout).not.toContain('Is the guard');
    // a folder on the path of the installer, the guard tree or the given files, open to anyone
    for (const rel of ['mac', '.', 'guard', 'inputs']) {
      const b = box();
      const at = join(b.stage, rel);
      chmodSync(at, 0o777);
      const r = run(b, ANSWERS);
      expect(r.code, rel).toBe(1);
      expect(r.err, rel).toContain('root-owned');
      expect(r.out, rel).not.toContain('Is the guard');
    }
    // a covered file open to anyone
    const b2 = box();
    chmodSync(join(b2.stage, 'guard/cli.ts'), 0o666);
    expect(run(b2, ANSWERS).err).toContain('root-owned');
    // a given file outside the prefix (in a real run: outside a root-owned chain)
    const b3 = box();
    writeFileSync(join(b3.scratch, 'check-runner'), 'x\n');
    const r3 = run(b3, ANSWERS, swap(b3.args, '--check-runner', join(b3.scratch, 'check-runner')));
    expect(r3.code).toBe(1);
    expect(r3.err).toContain('root-owned');
    // the installer reached through a link is refused, even to a good copy
    const b4 = box();
    const ln = join(realpathSync(b4.prefix), 'private/var/db/stage-link');
    symlinkSync(b4.stage, ln);
    const r4 = spawnSync('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin', '/bin/zsh', '-f', join(ln, 'mac/install/guard-install'), ...b4.args], { encoding: 'utf8', input: ANSWERS, timeout: 60_000 });
    expect(r4.status).toBe(1);
    expect(r4.stdout).not.toContain('Is the guard');
  });

  test('C1: --print-manifest is the sorted list of path and sha256, hashed; stable, and changed by any covered file', () => {
    const a = makeTmp('guard-install-manifest');
    const one = stageTree(join(a, 'one'));
    const two = stageTree(join(a, 'two'));
    const r1 = pm(one);
    expect(r1.status, r1.stderr).toBe(0);
    expect(r1.stdout).toMatch(/^[0-9a-f]{64}\n$/);
    expect(r1.stdout.trim()).toBe(manifestOf(join(a, 'one')));
    expect(pm(one).stdout).toBe(r1.stdout);
    expect(pm(two).stdout, 'another place, same files').toBe(r1.stdout);
    // the worktree's own manifest, by the worktree's own installer
    expect(pm(INSTALLER).stdout.trim()).toBe(manifestOf(join(here, '..', '..')));
    // not covered: tests and the test helper
    writeFileSync(join(a, 'two/guard/extra.test.ts'), 'x\n');
    writeFileSync(join(a, 'two/guard/test-tmp.ts'), 'x\n');
    expect(pm(two).stdout).toBe(r1.stdout);
    // every covered file counts
    for (const f of covered(join(a, 'one'))) {
      const t = join(a, `t-${f.replace(/\//g, '_')}`);
      const inst = stageTree(t);
      writeFileSync(join(t, f), `${readFileSync(join(t, f), 'utf8')}\n`);
      const r = pm(inst);
      expect(r.status, f).toBe(0);
      expect(r.stdout, f).not.toBe(r1.stdout);
    }
    // a new program file counts too
    const t2 = join(a, 'new');
    const i2 = stageTree(t2);
    writeFileSync(join(t2, 'guard/new.ts'), 'export {};\n');
    expect(pm(i2).stdout).not.toBe(r1.stdout);
    // it takes no other option
    expect(pm(one, ['--project', PROJECT]).status).toBe(2);
  });

  test('C2: the sessions-side folders are made as the sessions\' user; root makes only the inbox, checks it, and sets its owner through a descriptor', () => {
    const b = box();
    const r = run(b, ANSWERS);
    expect(r.code, r.err).toBe(0);
    const s3 = stepOf(r.out, 3);
    const at = (p: string) => join(b.prefix, p);
    const home = at(`/Users/${OWNER}`);
    const there = s3.filter((c) => c.includes(home));
    // the folders above the inbox: made by the sessions' user, never chowned or chmodded by root
    for (const p of [`/Users/${OWNER}/Shared`, INBOX_ROOT, `${INBOX_ROOT}/${PROJECT}`]) {
      expect(there, p).toContain(`+ /usr/bin/sudo -u ${OWNER} /bin/mkdir -m 755 ${at(p)}`);
    }
    for (const c of there) expect(c, c).not.toMatch(/\/chown |\/chmod /);
    // the inbox: checks, mkdir by root, checks, the descriptor program, checks
    const i = (pred: (c: string) => boolean) => s3.findIndex(pred);
    const zParent0 = i((c) => c === `+ zstat -L -- ${at(`${INBOX_ROOT}/${PROJECT}`)}`);
    const mk = i((c) => c === `+ /bin/mkdir -m 700 ${at(INBOX)}`);
    const zInbox = i((c) => c === `+ zstat -L -- ${at(INBOX)}`);
    const own = i((c) => c.includes("'<inbox owner>'"));
    const zLast = s3.map((c, k) => (c === `+ zstat -L -- ${at(INBOX)}` ? k : -1)).filter((k) => k >= 0).at(-1)!;
    expect(zParent0).toBeGreaterThan(-1);
    expect(mk).toBeGreaterThan(zParent0);
    expect(zInbox).toBeGreaterThan(mk);
    expect(own).toBeGreaterThan(zInbox);
    expect(zLast).toBeGreaterThan(own);
    expect(s3[own]!.endsWith(' 1730')).toBe(true);
    expect(s3[own]).toContain(` -- ${at(INBOX)} `);
    expect(modeOf(at(INBOX))).toBe(0o1730);
    // the inbox program uses a descriptor opened without following links, and only fchown and fchmod
    const js = /readonly INBOX_JS='([^']*)'/.exec(readFileSync(INSTALLER, 'utf8'))![1]!;
    expect(js).toContain('O_NOFOLLOW');
    expect(js).toContain('O_DIRECTORY');
    expect(js).toMatch(/fchownSync/);
    expect(js).toMatch(/fchmodSync/);
    expect(js).not.toMatch(/[^f]chownSync|[^f]chmodSync|lchown/);
  });

  test('C2: the inbox program refuses a link, a file and another folder, and changes nothing through them', () => {
    const t = makeTmp('guard-install-inbox');
    const js = /readonly INBOX_JS='([^']*)'/.exec(readFileSync(INSTALLER, 'utf8'))![1]!;
    const go = (p: string, dev: bigint, ino: bigint) =>
      spawnSync(process.execPath, ['--input-type=module', '-e', js, '--', p, String(dev), String(ino), String(process.getuid!()), String(process.getgid!()), '1730'], { encoding: 'utf8', timeout: 10_000 });
    const good = join(t, 'inbox');
    mkdirSync(good, { mode: 0o700 });
    const st = statSync(good, { bigint: true });
    const ok = go(good, st.dev, st.ino);
    expect(ok.status, ok.stderr).toBe(0);
    expect(modeOf(good)).toBe(0o1730);
    // a link in the inbox's place, to a folder whose mode must not change
    const victim = join(t, 'victim');
    mkdirSync(victim, { mode: 0o755 });
    const vs = statSync(victim, { bigint: true });
    const ln = join(t, 'ln');
    symlinkSync(victim, ln);
    expect(go(ln, vs.dev, vs.ino).status).not.toBe(0);
    expect(modeOf(victim)).toBe(0o755);
    // a file (as a hard link to a root file would be)
    const file = join(t, 'file');
    writeFileSync(file, 'x', { mode: 0o644 });
    const fst = statSync(file, { bigint: true });
    expect(go(file, fst.dev, fst.ino).status).not.toBe(0);
    expect(modeOf(file)).toBe(0o644);
    // another folder than the one made
    const other = join(t, 'other');
    mkdirSync(other, { mode: 0o700 });
    expect(go(other, st.dev, st.ino).status).not.toBe(0);
    expect(modeOf(other)).toBe(0o700);
  });

  test('C2: a swap of the inbox or its parent during the install is refused, with the undo list', () => {
    for (const how of ['link', 'dir', 'parent']) {
      const b = box();
      const victim = join(b.prefix, 'victim');
      mkdirSync(victim, { mode: 0o755 });
      const r = run(b, ANSWERS, b.args, [`WIDEAWAKE_GUARD_DRYRUN_INBOX_SWAP=${how}`]);
      expect(r.code, how).toBe(1);
      expect(r.err, how).toContain('the inbox');
      expect(r.out, how).toContain('undo: ');
      expect(r.out, how).not.toContain('== step 4');
      expect(modeOf(victim), how).toBe(0o755);
    }
  });

  // ---- recovery -------------------------------------------------------------------------------
  const PINS_DIR = (b: Box) => join(b.prefix, 'Library/Wideawake', PROJECT, 'pins');
  /** A box after a dry-run install, with a made-up candidate ledger staged in his root-owned staging folder (checklist 5). */
  const installed = (extraPins: string[] = []) => {
    const b = box();
    expect(run(b, ANSWERS).code).toBe(0);
    const cand = join(b.stage, 'inputs/candidate.jsonl');
    writeFileSync(cand, '{"made":"up"}\n', { mode: 0o444 });
    const pins = PINS_DIR(b);
    chmodSync(pins, 0o755);
    for (const n of extraPins) writeFileSync(join(pins, n), `<earlier key ${n}>\n`, { mode: 0o444 });
    chmodSync(pins, 0o555);
    const args = ['--dry-run', '--prefix', b.prefix, '--recover', '--project', PROJECT, '--session-user', OWNER, '--node', NODE_PINNED, '--expect', manifestOf(b.stage)];
    return { b, args, cand };
  };
  const GHOME_T = `/private/var/db/wideawake-guard/${PROJECT}`;
  const GH_LEDGER = `${GHOME_T}/recover-github-ledger.jsonl`;
  const snapshot = (dir: string) => Object.fromEntries(readdirSync(dir).sort().map((n) => [n, readFileSync(join(dir, n), 'utf8')]));

  test('recover: next_pin_n gives the next key number with no gap, and refuses a gap or a strange name', () => {
    const t = makeTmp('guard-install-n');
    let k = 0;
    const n = (files: string[]) => {
      const d = join(t, String(++k));
      mkdirSync(d);
      for (const f of files) writeFileSync(join(d, f), 'x');
      return spawnSync('/bin/zsh', ['-f', '-c', `source ${INSTALLER}; next_pin_n ${d}`], { encoding: 'utf8' });
    };
    expect(n(['guard-pub.pem', 'pins.json']).stdout).toBe('2\n');
    expect(n(['guard-pub.pem', 'guard-pub-2.pem']).stdout).toBe('3\n');
    expect(n(['guard-pub.pem', 'guard-pub-2.pem', 'guard-pub-3.pem', ...Array.from({ length: 8 }, (_, i) => `guard-pub-${i + 4}.pem`)]).stdout).toBe('12\n');
    for (const bad of [['guard-pub.pem', 'guard-pub-3.pem'], ['guard-pub.pem', 'guard-pub-02.pem'], ['guard-pub.pem', 'guard-pub-1.pem'], ['guard-pub.pem', 'guard-pub.pem.bak'], ['guard-pub-2.pem'], []]) {
      const r = n(bad);
      expect(r.status, bad.join(' ')).not.toBe(0);
      expect(r.stdout, bad.join(' ')).toBe('');
    }
  });

  test('recover: stops the daemon, makes the key as the guard user, pins it as the next guard-pub-<n>.pem on yes, runs recover as the guard user, starts the daemon', () => {
    const { b, args, cand } = installed(['guard-pub-2.pem']);
    const before = snapshot(PINS_DIR(b));
    const r = run(b, `${cand}\n7\nyes\n`, args);
    expect(r.code, r.err).toBe(0);
    const c = cmds(r.out);
    const idx = (re: RegExp) => c.findIndex((x) => re.test(x));
    const stop = idx(/launchctl bootout system\/local\.wideawake\.guard\.acme-shop$/);
    const gen = idx(/sudo -u _guard_acme-shop .*ecparam -name prime256v1 -genkey/);
    const rec = idx(/cli\.ts recover /);
    const start = idx(/launchctl bootstrap system .*local\.wideawake\.guard\.acme-shop\.plist$/);
    expect(stop).toBeGreaterThan(-1);
    expect(gen).toBeGreaterThan(stop);
    expect(rec).toBeGreaterThan(gen);
    expect(start).toBeGreaterThan(rec);
    expect(r.out.indexOf('new key fingerprint')).toBeGreaterThan(-1);
    expect(r.out.indexOf('new key fingerprint')).toBeLessThan(r.out.indexOf('Pin it as guard-pub-3.pem'));
    expect(c[rec]).toBe(`+ /usr/bin/sudo -u ${GUARD_USER} /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/private/var/db/wideawake-guard/${PROJECT} ${join(realpathSync(b.prefix), NODE_PINNED)} /Library/Wideawake/${PROJECT}/guard/cli.ts recover --pins /Library/Wideawake/${PROJECT}/pins --candidate /private/var/db/wideawake-guard/${PROJECT}/recover-candidate.jsonl --floor 7 --github-ledger ${GH_LEDGER} --github-main ${MAIN} '<' /dev/tty`);
    // the new key is pinned, 444, the folder back to 555, and nothing earlier changed
    const after = snapshot(PINS_DIR(b));
    expect(Object.keys(after).sort()).toEqual([...Object.keys(before), 'guard-pub-3.pem'].sort());
    for (const [k, v] of Object.entries(before)) expect(after[k], k).toBe(v);
    expect(modeOf(join(PINS_DIR(b), 'guard-pub-3.pem'))).toBe(0o444);
    expect(modeOf(PINS_DIR(b))).toBe(0o555);
    expect(r.out).toMatch(/^pin [0-9a-f]{64} {2}\/Library\/Wideawake\/acme-shop\/pins\/guard-pub-3\.pem$/m);
  });

  test('recover: the guard program runs only as the guard user, never as root', () => {
    const { b, args, cand } = installed();
    const r = run(b, `${cand}\n7\nyes\n`, args);
    expect(r.code, r.err).toBe(0);
    // every run of the guard program (the copy of its file in recover step 2 is not a run)
    const guardRuns = cmds(r.out).filter((x) => / \/Library\/Wideawake\/[^ ]+\/guard\/cli\.ts (run|recover|restore)\b/.test(x));
    expect(guardRuns).toHaveLength(1);
    expect(guardRuns[0]).toMatch(new RegExp(`^\\+ /usr/bin/sudo -u ${GUARD_USER} /usr/bin/env -i `));
    const src = readFileSync(INSTALLER, 'utf8').split('\n').filter((l) => /cli\.ts recover/.test(l) && !l.trim().startsWith('#'));
    expect(src.length).toBeGreaterThan(0);
    for (const l of src) expect(l, l).toMatch(/\$SUDO -u \$GUARD_USER /);
  });

  test('recover: without yes nothing is pinned, recover does not run, and the undo starts the daemon again', () => {
    for (const ans of ['no', '', 'YES', 'yes please']) {
      const { b, args, cand } = installed();
      const before = snapshot(PINS_DIR(b));
      const r = run(b, `${cand}\n7\n${ans}\n`, args);
      expect(r.code, ans).toBe(1);
      expect(r.err, ans).toContain('not pinned');
      expect(snapshot(PINS_DIR(b)), ans).toEqual(before);
      expect(cmds(r.out).some((x) => /\/guard\/cli\.ts recover /.test(x)), ans).toBe(false);
      expect(r.out, ans).toMatch(/^undo: .*launchctl bootstrap system .*\.plist$/m);
    }
  });

  test('recover: a pinned public key is never removed or replaced', () => {
    const src = readFileSync(INSTALLER, 'utf8').split('\n').filter((l) => !l.trim().startsWith('#'));
    for (const l of src.filter((x) => /\$PINS\/guard-pub/.test(x))) expect(l, l).not.toMatch(/\$RM|\/bin\/rm|\bmv\b|\$MV/);
    // the write of a new pin never overwrites one that is there
    const { b, args, cand } = installed();
    const pins = PINS_DIR(b);
    chmodSync(pins, 0o755);
    writeFileSync(join(pins, 'guard-pub-2.pem'), 'keep me\n', { mode: 0o444 });
    chmodSync(pins, 0o555);
    const r = run(b, `${cand}\n7\nyes\n`, args);
    expect(r.code, r.err).toBe(0);
    expect(readFileSync(join(pins, 'guard-pub-2.pem'), 'utf8')).toBe('keep me\n');
    expect(existsSync(join(pins, 'guard-pub-3.pem'))).toBe(true);
  });

  test('recover: refused when the guard is not installed, or the candidate or floor is bad', () => {
    const b = box();
    const args = ['--dry-run', '--prefix', b.prefix, '--recover', '--project', PROJECT, '--session-user', OWNER, '--node', NODE_PINNED, '--expect', manifestOf(b.stage)];
    const r = run(b, `${join(b.stage, 'inputs/candidate.jsonl')}\n7\nyes\n`, args);
    expect(r.code).toBe(1);
    expect(r.err).toContain('not installed');
    expect(cmds(r.out)).toEqual([]);
    const { b: b2, args: a2, cand } = installed();
    const bad = run(b2, '/nowhere/ledger.jsonl\n/no\n/x\n/y\n/z\n', a2);
    expect(bad.code).toBe(1);
    expect(cmds(bad.out)).toEqual([]);
    const floor = run(b2, `${cand}\nseven\n`, a2);
    expect(floor.code).toBe(1);
    expect(cmds(floor.out)).toEqual([]);
  });

  // ---- N1 and N2: root never reads a candidate through the sessions' folders; GitHub's record is fetched ----------
  test('recover: root takes a candidate only from a root-owned folder chain closed to the sessions, never through a link', () => {
    const { b, args, cand } = installed();
    // a folder anyone can write, as a sessions' folder would be to them, and a link to the staged file
    const open = join(b.stage, 'open');
    mkdirSync(open);
    chmodSync(open, 0o777);
    writeFileSync(join(open, 'candidate.jsonl'), '{"made":"up"}\n', { mode: 0o444 });
    const link = join(b.stage, 'inputs/link.jsonl');
    symlinkSync(cand, link);
    // the staged file itself, reached through the sessions' outbox: the dots are
    // the one reason to refuse it, so the path is written out (join() would fold them away) and holds no link
    const dotted = `${realpathSync(b.prefix)}/Library/Wideawake/${PROJECT}/outbox/../../../../${STAGE_REL}/inputs/candidate.jsonl`;
    expect(realpathSync(dotted)).toBe(realpathSync(cand));
    for (const p of [join(open, 'candidate.jsonl'), link, dotted]) {
      const r = run(b, `${p}\n${p}\n${p}\n${p}\n${p}\n${p}\n`, args);
      expect(r.code, p).toBe(1);
      expect(r.out, p).toContain('not a plain file in a root-owned folder chain closed to the sessions');
      expect(cmds(r.out), p).toEqual([]);
    }
    chmodSync(open, 0o755);
  });

  test("recover: fetches GitHub's main and guard/ledger as the App, as the guard user, before the old key moves, and hands both to recover", () => {
    const { b, args, cand } = installed();
    writeFileSync(join(b.prefix, GHOME_T, 'guard-key.pem'), '<made-up old key>\n');
    const r = run(b, `${cand}\n7\nyes\n`, args);
    expect(r.code, r.err).toBe(0);
    const c = cmds(r.out);
    const idx = (re: RegExp) => c.findIndex((x) => re.test(x));
    const fetch = idx(/<fetch_record>/);
    expect(idx(/\/bin\/mv -n .*guard-key\.pem/)).toBeGreaterThan(-1);
    expect(c[fetch]).toBe(
      `+ /usr/bin/sudo -u ${GUARD_USER} /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=${GHOME_T} GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 /bin/zsh -f -c '<fetch_record>' fetch https://example.test/acme/${PROJECT}.git 12345 67890 ${GHOME_T}/github-app.pem ${GHOME_T}/guard.git ${GH_LEDGER}`,
    );
    expect(fetch).toBeGreaterThan(idx(/launchctl bootout system\//));
    expect(fetch).toBeLessThan(idx(/\/bin\/mv -n .*guard-key\.pem/));
    expect(r.out).toContain(`GitHub's main: ${MAIN}`);
    // the staged candidate goes to the guard user by tee, read from the staging folder
    expect(c).toContain(`+ /usr/bin/sudo -u ${GUARD_USER} /usr/bin/tee ${GHOME_T}/recover-candidate.jsonl '<' ${cand}`);
    expect(idx(/cli\.ts recover .* --github-ledger .* --github-main [0-9a-f]{40} /)).toBeGreaterThan(fetch);
    // and both temporary files go
    expect(c).toContain(`+ /usr/bin/sudo -u ${GUARD_USER} /bin/rm -f -- ${GHOME_T}/recover-candidate.jsonl ${GH_LEDGER}`);
    // nothing printed carries a token
    for (const l of lines(r.out + r.err)) expect(l).not.toMatch(/Bearer|x-access-token|ghs_/);
  });

  test("recover: an empty answer takes GitHub's ledger itself as the candidate, copied by the guard user", () => {
    const { b, args } = installed();
    const r = run(b, `\n7\nyes\n`, args);
    expect(r.code, r.err).toBe(0);
    const c = cmds(r.out);
    expect(c).toContain(`+ /usr/bin/sudo -u ${GUARD_USER} /bin/cp -- ${GH_LEDGER} ${GHOME_T}/recover-candidate.jsonl`);
    expect(c.some((x) => x.includes('/usr/bin/tee'))).toBe(false);
  });

  test("recover: `local` takes the guard's own local guard/ledger branch as the candidate, read by the guard user from its bare repository", () => {
    const { b, args } = installed();
    const r = run(b, `local\n7\nyes\n`, args);
    expect(r.code, r.err).toBe(0);
    const c = cmds(r.out);
    const take = c.filter((x) => x.includes('cat-file blob'));
    expect(take).toHaveLength(1);
    expect(take[0]).toMatch(new RegExp(`^\\+ /usr/bin/sudo -u ${GUARD_USER} /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=${GHOME_T} GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_NO_REPLACE_OBJECTS=1 /bin/zsh -f -c `));
    expect(take[0]).toContain(`refs/heads/guard/ledger:ledger.jsonl`);
    expect(take[0]).toMatch(new RegExp(` local ${GHOME_T}/guard\\.git ${GHOME_T}/recover-candidate\\.jsonl$`));
    expect(c.some((x) => x.includes('/usr/bin/tee') || x.includes('/bin/cp -- '))).toBe(false);
    expect(c.findIndex((x) => x.includes('cat-file blob'))).toBeLessThan(c.findIndex((x) => /cli\.ts recover /.test(x)));
  });

  test('recover: first puts the staged, manifest-checked guard code over the installed one, root-owned 444, after the stop and before the fetch', () => {
    const { b, args, cand } = installed();
    const dir = join(b.prefix, 'Library/Wideawake', PROJECT, 'guard');
    // an older program is installed
    chmodSync(dir, 0o755);
    chmodSync(join(dir, 'cli.ts'), 0o644);
    writeFileSync(join(dir, 'cli.ts'), '// an older cli\n');
    writeFileSync(join(dir, 'gone.ts'), '// a file the reviewed code no longer has\n');
    chmodSync(dir, 0o555);
    const r = run(b, `${cand}\n7\nyes\n`, args);
    expect(r.code, r.err).toBe(0);
    const c = cmds(r.out);
    const idx = (re: RegExp) => c.findIndex((x) => re.test(x));
    const pdir = join(b.prefix, 'Library/Wideawake', PROJECT, 'guard');
    const aside = idx(new RegExp(`^\\+ /bin/mv -n ${pdir} ${pdir}\\.before-recover-\\d+$`));
    const stop = idx(/launchctl bootout system\//);
    const fetch = idx(/<fetch_record>/);
    expect(aside).toBeGreaterThan(stop);
    expect(fetch).toBeGreaterThan(aside);
    const staged = readdirSync(join(b.stage, 'guard')).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts') && n !== 'test-tmp.ts').sort();
    for (const n of staged) {
      const cp = idx(new RegExp(`^\\+ /bin/cp -P ${join(b.stage, 'guard', n).replace(/\./g, '\\.')} ${pdir}/${n.replace(/\./g, '\\.')}$`));
      expect(cp, n).toBeGreaterThan(aside);
      expect(cp, n).toBeLessThan(fetch);
      expect(readFileSync(join(dir, n), 'utf8'), n).toBe(readFileSync(join(b.stage, 'guard', n), 'utf8'));
      expect(modeOf(join(dir, n)), n).toBe(0o444);
    }
    expect(readdirSync(dir).sort()).toEqual(staged);
    expect(modeOf(dir)).toBe(0o555);
    expect(idx(new RegExp(`^\\+ /usr/sbin/chown -R root:wheel ${pdir}$`))).toBeLessThan(fetch);
    // the older program is kept aside, not run
    const kept = readdirSync(join(b.prefix, 'Library/Wideawake', PROJECT)).filter((n) => n.startsWith('guard.before-recover-'));
    expect(kept).toHaveLength(1);
    expect(readFileSync(join(b.prefix, 'Library/Wideawake', PROJECT, kept[0]!, 'cli.ts'), 'utf8')).toBe('// an older cli\n');
    for (const k of kept) chmodSync(join(b.prefix, 'Library/Wideawake', PROJECT, k), 0o755);
  });

  test('recover: a stop after the code is replaced prints the undo that puts the older program back', () => {
    const { b, args, cand } = installed();
    const r = run(b, `${cand}\n7\nyes\n`, args, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=3']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^undo: \( cd -P -- '[^']*\/Library\/Wideawake\/acme-shop' && .* && \/bin\/rm -rf -- '\.\/guard' \)$/m);
    expect(r.out).toMatch(/^undo: \/bin\/mv -n .*\/Library\/Wideawake\/acme-shop\/guard\.before-recover-\d+ .*\/Library\/Wideawake\/acme-shop\/guard$/m);
    const u = lines(r.out).filter((l) => l.startsWith('undo:'));
    expect(u.findIndex((l) => l.includes("rm -rf -- './guard'"))).toBeGreaterThan(-1);
    expect(u.findIndex((l) => l.includes("rm -rf -- './guard'"))).toBeLessThan(u.findIndex((l) => l.includes('guard.before-recover-')));
    for (const k of readdirSync(join(b.prefix, 'Library/Wideawake', PROJECT)).filter((n) => n.startsWith('guard'))) chmodSync(join(b.prefix, 'Library/Wideawake', PROJECT, k), 0o755);
  });

  test('fetch_main and fetch_record never follow a redirect with the token', () => {
    for (const fn of ['fetch_main', 'fetch_record']) {
      const body = spawnSync('/bin/zsh', ['-f', '-c', `source ${INSTALLER}; typeset -f ${fn}`], { encoding: 'utf8' }).stdout;
      expect(body, fn).toMatch(/GIT_CONFIG_COUNT=3 /);
      expect(body, fn).toMatch(/GIT_CONFIG_KEY_2=http\.followRedirects GIT_CONFIG_VALUE_2=false/);
    }
  });

  test('recover: a fetch failure stops before the old key moves, and points to the checklist', () => {
    const { b, args, cand } = installed();
    const r = run(b, `${cand}\n7\nyes\n`, args, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=3']);
    expect(r.code).toBe(1);
    expect(cmds(r.out).some((x) => /guard-key\.pem/.test(x))).toBe(false);
    expect(r.out).toMatch(/^undo: .*launchctl bootstrap system .*\.plist$/m);
    const src = readFileSync(INSTALLER, 'utf8');
    expect(src).toMatch(/die "refused: could not fetch GitHub's main and guard\/ledger as the App[^"]*the installer does not recover it"/);
  });

  test("fetch_record, with stub curl and plutil and a file:// repository, keeps the token out of argv and output, writes GitHub's ledger, prints main, and leaves the guard's own refs alone", () => {
    const root = makeTmp('guard-install-fetchrec');
    const TOKEN = 'STUB-INSTALLATION-TOKEN-888';
    const stubs = join(root, 'stubs');
    mkdirSync(stubs);
    const log = join(root, 'argv.log');
    const stub = (name: string, body: string) => writeFileSync(join(stubs, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    stub('curl', `echo "curl $*" >> '${log}'; cat > '${log}.stdin'; [ -n "$STUB_CURL_FAIL" ] && exit 22; echo '{"token":"${TOKEN}"}'`);
    stub('plutil', `echo "plutil $*" >> '${log}'; cat > /dev/null; echo '${TOKEN}'`);
    stub('git', `echo "git $*" >> '${log}'; exec /usr/bin/git "$@"`);
    const src = join(root, 'src');
    const git = (cwd: string, ...a: string[]) => spawnSync('/usr/bin/git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...a], { cwd, encoding: 'utf8' });
    mkdirSync(src);
    git(src, 'init', '-q', '-b', 'main');
    git(src, 'commit', '-q', '--allow-empty', '-m', 'x');
    const head = git(src, 'rev-parse', 'main').stdout.trim();
    const LEDGER = '{"line":["made-up"],"sig":"x"}\n';
    git(src, 'checkout', '-q', '--orphan', 'guard/ledger');
    writeFileSync(join(src, 'ledger.jsonl'), LEDGER);
    git(src, 'add', 'ledger.jsonl');
    git(src, 'commit', '-q', '-m', 'ledger 0');
    git(src, 'checkout', '-q', 'main');
    // the guard's own repository, with a main of its own that must not move
    const repo = join(root, 'guard.git');
    git(root, 'init', '-q', '--bare', repo);
    git(src, 'push', '-q', repo, 'main:refs/heads/main');
    const keyFile = join(root, 'app.pem');
    writeFileSync(keyFile, generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }), { mode: 0o600 });
    const body = spawnSync('/bin/zsh', ['-f', '-c', `source ${INSTALLER}; typeset -f fetch_record`], { encoding: 'utf8' }).stdout;
    expect(body).toContain('fetch_record');
    expect(body).toContain('transfer.fsckObjects');
    expect(body).toMatch(/GIT_CONFIG_KEY_0="?http\.\$url\.extraHeader/);
    const call = (extra: string[], url: string, out: string) =>
      spawnSync('/usr/bin/env', ['-i', `PATH=${stubs}:/usr/bin:/bin`, `HOME=${root}`, 'GIT_CONFIG_NOSYSTEM=1', 'GIT_CONFIG_GLOBAL=/dev/null', ...DEV_LINES, ...extra, '/bin/zsh', '-f', '-c', `${body}; fetch_record "$@"`, 'fetch', url, '12345', '67890', keyFile, repo, out], { encoding: 'utf8', timeout: 60_000 });
    const out = join(root, 'github-ledger.jsonl');
    const ok = call([], `file://${src}`, out);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toBe(`${head}\n`);
    expect(readFileSync(out, 'utf8')).toBe(LEDGER);
    expect(modeOf(out)).toBe(0o600);
    expect(git(repo, 'for-each-ref', '--format=%(refname)', 'refs/heads/').stdout).toBe('refs/heads/main\n');
    const seen = readFileSync(log, 'utf8');
    const b64 = Buffer.from(`x-access-token:${TOKEN}`).toString('base64');
    for (const text of [seen, ok.stdout, ok.stderr]) {
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain(b64);
    }
    expect(readFileSync(`${log}.stdin`, 'utf8')).toContain('Authorization: Bearer ');
    // it never writes over a file that is there
    expect(call([], `file://${src}`, out).status).not.toBe(0);
    // no guard/ledger on GitHub: it fails and writes nothing
    const bare = join(root, 'no-ledger.git');
    git(root, 'init', '-q', '--bare', bare);
    git(src, 'push', '-q', bare, 'main:refs/heads/main');
    const none = call([], `file://${bare}`, join(root, 'none.jsonl'));
    expect(none.status).not.toBe(0);
    expect(none.stdout).toBe('');
    expect(existsSync(join(root, 'none.jsonl'))).toBe(false);
    // curl fails: nothing
    const bad = call(['STUB_CURL_FAIL=1'], `file://${src}`, join(root, 'bad.jsonl'));
    expect(bad.status).not.toBe(0);
    expect(bad.stdout).toBe('');
    expect(existsSync(join(root, 'bad.jsonl'))).toBe(false);
  });

  test('M9: the fetch checks every object and sends the header only to the target', () => {
    const body = spawnSync('/bin/zsh', ['-f', '-c', `source ${INSTALLER}; typeset -f fetch_main`], { encoding: 'utf8' }).stdout;
    expect(body).toContain('transfer.fsckObjects');
    expect(body).toMatch(/GIT_CONFIG_KEY_0="?http\.\$url\.extraHeader/);
    expect(body).not.toMatch(/GIT_CONFIG_KEY_\d=http\.extraHeader/);
  });
});

// What a terminal does can only be shown at one (answer-keys-terminal.test.ts). Here a copy of the installer takes
// its input for a terminal, and a stand-in for stty says when the settings are changed and when they are given back.
describe('the questions at a terminal, with a stand-in for it', () => {
  const [INTERRUPT, END_OF_INPUT, BACKSPACE, ESCAPE, KILL_LINE] = [3, 4, 127, 27, 21].map((n) => String.fromCharCode(n)) as [string, string, string, string, string];
  const KEYS = '[stand-in: key by key]';
  const BACK = '[stand-in: as before]';
  const WAS = 'made-up:settings=1:before=2';
  const SET = '-icanon -isig -iexten -ixon -echo icrnl -inlcr -igncr min 1 time 0';
  // While a step works: with ^S at work, an output stopped in a step would stay stopped at the next question, where ^Q and ^C are only characters.
  const QUIET = `${WAS} -echo -ixon`;
  /** A stand-in for stty that says nothing itself. */
  const SILENT = `[ "$1" != -g ] || echo '${WAS}'`;
  const RAN = 'echo ran-in-the-shell';
  const [Q_YES, Q_PATH, Q_KEY, Q_HASH] = ['Type yes: ', 'Path of the downloaded App key file', 'App key (hidden', 'Type the hash of main'] as const;
  // In parts, so that no check takes the made-up key for a real one.
  const KEY_LINE = (word: string) => ['-----', word, ' RSA PRIVATE KEY-----'].join('');
  /** A made-up key of the size of a real one: 49 lines of 64 characters. */
  const LONG_KEY = `${KEY_LINE('BEGIN')}\n${Array.from({ length: 49 }, (_, i) => `MADEUP${String(i).padStart(2, '0')}`.repeat(8)).join('\n')}\n${KEY_LINE('END')}\n`;
  type Steps = [wait: string, send: string | NodeJS.Signals][];

  /** The staged installer, made to take its input for a terminal, with the stand-in for stty, and with one for mkdir where a script for it is given. */
  function standIn(b: Box, stty = `case "$1" in -g) echo '${WAS}' ;; -icanon) echo '${KEYS}' ;; *) echo '${BACK}' ;; esac`, mkdir?: string): { b: Box; calls: () => string[] } {
    const [tool, log] = [join(b.root, 'stty'), join(b.root, 'stty-calls')];
    writeFileSync(tool, `#!/bin/sh\necho "$*" >> '${log}'\n${stty}\n`, { mode: 0o755 });
    let src = readFileSync(b.installer, 'utf8');
    const swaps = [['STTY=/bin/stty ', `STTY=${tool} `], ['[[ -t 0 ]]', 'true']];
    if (mkdir !== undefined) {
      writeFileSync(join(b.root, 'mkdir'), `#!/bin/sh\necho x >> '${b.root}/mkdirs'\nn=$(($(/usr/bin/wc -l < '${b.root}/mkdirs')))\n${mkdir}\nexec /bin/mkdir "$@"\n`, { mode: 0o755 });
      swaps.push([' MKDIR=/bin/mkdir ', ` MKDIR=${b.root}/mkdir `]);
    }
    for (const [from, to] of swaps as [string, string][]) {
      expect(src.split(from), from).toHaveLength(2);
      src = src.replace(from, to);
    }
    writeFileSync(b.installer, src);
    writeFileSync(join(b.prefix, DOWNLOAD), LONG_KEY);
    const expected = manifestOf(b.stage);
    b.args = b.args.map((a, i) => (b.args[i - 1] === '--expect' ? expected : a));
    return { b, calls: () => (existsSync(log) ? lines(readFileSync(log, 'utf8').trimEnd()) : []) };
  }

  /** Runs it with the input held open, as a terminal's is; each text is sent, or each signal, once the words before it are out. Then `cat` prints what was left. */
  async function talk(b: Box, steps: Steps, args = b.args, env: string[] = []) {
    const child = startGroup('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin:/usr/sbin:/sbin', ...env, `TMPDIR=${b.scratch}`, `HOME=${b.root}`, ...DEV_LINES, '/bin/sh', '-c',
      '/bin/sh -c \'echo "pid=$$"; exec "$0" "$@"\' "$@"; echo "code=$?"; echo left-begin; /bin/cat', 'sh', '/bin/zsh', '-f', b.installer, ...args]);
    const todo = [...steps];
    let [out, err, from] = ['', '', 0];
    child.stdout.on('data', (d) => {
      out += d;
      for (let next = todo[0]; next !== undefined && out.indexOf(next[0], from) >= 0; next = todo[0]) {
        todo.shift();
        from = out.indexOf(next[0], from) + next[0].length;
        if (/^SIG[A-Z]+$/.test(next[1])) process.kill(Number(/^pid=(\d+)$/m.exec(out)![1]), next[1] as NodeJS.Signals);
        else child.stdin.write(next[1]);
      }
      if (out.includes('left-begin\n')) child.stdin.end();
    });
    child.stderr.on('data', (d) => (err += d));
    const stop = setTimeout(() => child.stdin.end(), 45_000);
    await new Promise((res) => child.on('close', res));
    clearTimeout(stop);
    const [said, left] = out.split('left-begin\n') as [string, string | undefined];
    return { out: said, err, left, sent: todo.length === 0, code: Number(/^code=(\d+)$/m.exec(said)?.[1] ?? -1), marks: said.match(/\[stand-in: [a-z ]+\]/g) ?? [] };
  }
  type Talk = Awaited<ReturnType<typeof talk>>;

  /** Nothing is left for the shell, nothing of the key is shown, and the last word on the settings is that they are back. */
  function clean(r: Talk, code: number): void {
    expect({ code: r.code, left: r.left, sent: r.sent, last: r.marks.at(-1) }, r.out + r.err).toEqual({ code, left: '', sent: true, last: BACK });
    expect(r.out + r.err).not.toMatch(/MADEUP|PRIVATE KEY/);
    expect(r.marks.filter((m) => m === KEYS)).toHaveLength(r.marks.filter((m) => m === BACK).length);
  }
  const upToKey: Steps = [[Q_YES, 'yes\n'], [Q_PATH, `${DOWNLOAD}\n`]];
  const good: Steps = [...upToKey, [Q_KEY, LONG_KEY], [Q_HASH, `${MAIN}\n`]];

  test('a good run: read key by key while it asks, with no echo while a step works; the settings are read once', async () => {
    const { b, calls } = standIn(box());
    const r = await talk(b, good);
    clean(r, 0);
    expect(r.err).toBe('');
    const order = [KEYS, Q_YES, Q_PATH, Q_KEY, BACK, '== step 2', '== step 9', KEYS, Q_HASH, MAIN, BACK, '<line 0 writer>', '== step 10', 'done\n', KEYS, BACK];
    let at = 0;
    for (const word of order) {
      const found = r.out.indexOf(word, at);
      expect(found, `${word} after ${at}\n${r.out}`).toBeGreaterThan(-1);
      at = found + word.length;
    }
    expect(r.marks).toEqual([KEYS, BACK, KEYS, BACK, KEYS, BACK]);
    expect(calls()).toEqual(['-g', SET, QUIET, SET, QUIET, SET, WAS]);
    // the path is hidden as before, and the typed hash and yes are shown
    expect(r.out + r.err).not.toContain('Downloads');
    expect(r.out).toContain(`${Q_YES}yes\n`);
    expect(r.out).toContain(`as line 0: ${MAIN}\n`);
  });

  test('^D twice and a command in the middle of the pasted key: refused, and nothing reaches the shell', async () => {
    const { b } = standIn(box());
    const half = LONG_KEY.length / 2;
    const r = await talk(b, [...upToKey, [Q_KEY, `${LONG_KEY.slice(0, half)}${END_OF_INPUT}${END_OF_INPUT}${RAN}\n${LONG_KEY.slice(half)}`]]);
    clean(r, 1);
    expect(r.err).toContain('does not match the downloaded file; nothing was done');
    expect(r.out + r.err).not.toMatch(/ran-in-the-shell|== step 2|undo:/);
  });

  test('^D twice and a command after the END line are dropped before step 2, and do not answer the next question', async () => {
    const { b } = standIn(box());
    const r = await talk(b, [...upToKey, [Q_KEY, `${LONG_KEY}${END_OF_INPUT}${END_OF_INPUT}${RAN}\nand-a-part`], [Q_HASH, `${MAIN}\n`]]);
    clean(r, 0);
    expect(r.out).not.toContain('try again');
    expect(r.out + r.err).not.toMatch(/ran-in-the-shell|and-a-part/);
  });

  test('^D twice and a command at the path: neither a path nor a command', async () => {
    const { b } = standIn(box());
    const r = await talk(b, [[Q_YES, 'yes\n'], [Q_PATH, `${END_OF_INPUT}${END_OF_INPUT}${RAN}\n`], ['not a usable path', INTERRUPT]]);
    clean(r, 130);
    expect(r.out + r.err).not.toContain('ran-in-the-shell');
  });

  test('the whole key at the path: refused after five lines, and the rest reaches nobody', async () => {
    const { b } = standIn(box());
    const r = await talk(b, [[Q_YES, 'yes\n'], [Q_PATH, LONG_KEY]]);
    clean(r, 1);
    expect(r.err).toContain('too many tries');
  });

  test('^D twice and a command after the hash of line 0, and after a step has begun, reach nobody', async () => {
    const { b } = standIn(box());
    const r = await talk(b, [...good.slice(0, 3), [Q_HASH, `${MAIN}\n${END_OF_INPUT}${END_OF_INPUT}${RAN}\n`], ['== step 10', `${END_OF_INPUT}${END_OF_INPUT}${RAN}\nand-a-part`]]);
    clean(r, 0);
    expect(r.out + r.err).not.toContain('ran-in-the-shell');
  });

  test('five wrong hashes end it with the undo list, and what follows them is dropped', async () => {
    const { b } = standIn(box());
    const r = await talk(b, [...good.slice(0, 3), [Q_HASH, `${'b'.repeat(40)}\n`.repeat(6) + RAN]]);
    clean(r, 1);
    expect(r.err).toContain('too many tries');
    expect(r.out).toContain('undo: the install stopped part way');
  });

  test('^C ends it with 130: with no undo list at the key, with one at the hash of line 0', async () => {
    const { b } = standIn(box());
    const early = await talk(b, [...upToKey, [Q_KEY, `${LONG_KEY.slice(0, 500)}${INTERRUPT}${LONG_KEY.slice(500)}${RAN}\n`]]);
    clean(early, 130);
    expect(early.err).toBe('guard-install: interrupted\n');
    expect(early.out).not.toContain('undo:');
    const late = await talk(b, [...good.slice(0, 3), [Q_HASH, `aaa${INTERRUPT}${RAN}\n`]]);
    clean(late, 130);
    expect(late.err).toBe('guard-install: interrupted\n');
    expect(late.out).toContain('make a new App key at GitHub');
    expect(late.out.match(/^undo: the install stopped/gm)).toHaveLength(1);
  });

  test.each([['SIGHUP', 129, 'hung up'], ['SIGINT', 130, 'interrupted'], ['SIGQUIT', 131, 'quit'], ['SIGTERM', 143, 'terminated']] as const)('%s at the key and at the hash of line 0 says so, and gives the settings back once', async (signal, code, word) => {
    const { b } = standIn(box());
    const early = await talk(b, [...upToKey, [Q_KEY, signal]]);
    clean(early, code);
    expect(early.err).toBe(`guard-install: ${word}\n`);
    expect(early.marks).toEqual([KEYS, BACK]);
    expect(early.out).not.toContain('undo:');
    const late = await talk(b, [...good.slice(0, 3), [Q_HASH, signal]]);
    clean(late, code);
    expect(late.err).toBe(`guard-install: ${word}\n`);
    expect(late.out).toContain('undo: the install stopped part way');
    expect(late.marks).toEqual([KEYS, BACK, KEYS, BACK]);
  });

  test('a step that fails still empties the input on the way out, after the undo list', async () => {
    const { b } = standIn(box());
    const r = await talk(b, [...good.slice(0, 3), ['== step 3', `${RAN}\n`]], b.args, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']);
    clean(r, 1);
    expect(r.marks).toEqual([KEYS, BACK, KEYS, BACK]);
    expect(r.out.lastIndexOf('undo')).toBeLessThan(r.out.lastIndexOf(KEYS));
  });

  test('a backspace takes one character back, and only printable characters are shown', async () => {
    const { b } = standIn(box());
    const typed = DOWNLOAD.replace('Downloads', `Downlx${BACKSPACE}oads`);
    const r = await talk(b, [[Q_YES, `yes${ESCAPE}[31m\n`]]);
    clean(r, 1);
    expect(r.out).toContain('yes[31m\n');
    expect(r.out).not.toContain(ESCAPE);
    const path = await talk(b, [[Q_YES, ` yex${BACKSPACE}s \t\n`], [Q_PATH, `${typed}\n`], ['found that file', INTERRUPT]]);
    clean(path, 130);
  });

  test('a recovery: the same at the candidate, the floor and the yes', async () => {
    const { b } = standIn(box());
    expect((await talk(b, good)).code).toBe(0);
    const args = ['--dry-run', '--prefix', b.prefix, '--recover', '--project', PROJECT, '--session-user', OWNER, '--node', NODE_PINNED, '--expect', manifestOf(b.stage)];
    const [cand, floor, pin] = ['Candidate ledger: ', 'Floor: ', 'Pin it as guard-pub-2.pem?'] as const;
    const none = await talk(b, [[cand, `${END_OF_INPUT}${END_OF_INPUT}${RAN}\n`], ['try again', `${INTERRUPT}${RAN}\n`]], args);
    clean(none, 130);
    expect(none.out).not.toMatch(/undo:|recover step 1/);
    const no = await talk(b, [[cand, 'local\n'], [floor, `7\n${END_OF_INPUT}${END_OF_INPUT}yes\n`], [pin, `no\n${END_OF_INPUT}${END_OF_INPUT}${RAN}\n`]], args);
    clean(no, 1);
    expect(no.err).toContain('the new key is not pinned');
    expect(no.out).toContain('undo: the recovery stopped part way');
    expect(no.out).not.toMatch(/ran-in-the-shell/);
    expect(no.marks).toEqual([KEYS, BACK, KEYS, BACK]);
  });

  test('settings that cannot be read or set: refused before the first question', async () => {
    for (const stty of ['exit 1', 'echo "two words"', `case "$1" in -g) echo '${WAS}' ;; -icanon) exit 1 ;; *) echo '${BACK}' ;; esac`]) {
      const { b } = standIn(box(), stty);
      const r = await talk(b, []);
      expect({ code: r.code, left: r.left }, stty).toEqual({ code: 1, left: '' });
      expect(r.err, stty).toBe("guard-install: refused: the terminal's settings could not be read or set\n");
      expect(r.out, stty).not.toContain(Q_YES);
    }
  });

  test('an output that closes while it asks: the settings are given back all the same', async () => {
    // This stand-in says nothing when it sets: it would meet the closed output itself.
    const { b, calls } = standIn(box(), SILENT);
    const r = await bash(b, '{ /bin/sleep 4; echo yes; /bin/sleep 4; } | /bin/zsh -f "$@" | /usr/bin/sed "/^== step 1/q"; echo "code=${PIPESTATUS[1]}"');
    expect(r.stdout, r.stderr).toMatch(/== step 1: [^\n]*\ncode=1\n$/);
    expect(r.stderr).toContain('a command failed unexpectedly');
    expect(calls().map((c) => c.split(' ')[0])).toEqual(['-g', '-icanon', WAS]);
  });

  // The step is held at a folder it makes: there the stand-in for mkdir sends ^C as a terminal does, to the shell and to itself, or to the shell alone.
  test.each([['the first folder of step 3', 1, 'kill -INT $$'], ['the first folder of step 3, which is still made', 1, ':'], ["a folder on the sessions' side", 11, 'kill -INT $$'], ['the inbox', 14, 'kill -INT $$']] as const)('^C in a step, at %s: 130, one word and one undo list', async (_, nth, itself) => {
    const { b } = standIn(box(), undefined, `[ "$n" != ${nth} ] || { kill -INT $PPID; ${itself}; }`);
    const r = await talk(b, good.slice(0, 3));
    clean(r, 130);
    expect(r.err).toBe('guard-install: interrupted\n');
    expect(r.out.match(/^undo: the install stopped/gm)).toHaveLength(1);
    expect(r.out).not.toContain('== step 4');
  });

  test('the key pasted again while the steps work does not answer the question of the hash, and is not shown', async () => {
    const { b } = standIn(box());
    const r = await talk(b, [...good.slice(0, 3), ['== step 3', LONG_KEY], [Q_HASH, `${MAIN}\n`]]);
    clean(r, 0);
    expect(r.out).not.toContain('try again');
  });

  test('a recovery: yes typed while the steps work does not pin the new key', async () => {
    const { b } = standIn(box());
    expect((await talk(b, good)).code).toBe(0);
    const args = ['--dry-run', '--prefix', b.prefix, '--recover', '--project', PROJECT, '--session-user', OWNER, '--node', NODE_PINNED, '--expect', manifestOf(b.stage)];
    const r = await talk(b, [['Candidate ledger: ', '\n'], ['Floor: ', '7\n'], ['== recover step 1', 'yes\n'], ['Pin it as guard-pub-2.pem?', 'no\n']], args);
    clean(r, 1);
    expect(r.err).toContain('the new key is not pinned');
    expect(readdirSync(join(b.prefix, 'Library/Wideawake', PROJECT, 'pins'))).not.toContain('guard-pub-2.pem');
  });

  test("a recovery to the end: the guard's own question finds an empty input, and shows what is typed", async () => {
    const { b, calls } = standIn(box());
    expect((await talk(b, good)).code).toBe(0);
    const from = calls().length;
    const args = ['--dry-run', '--prefix', b.prefix, '--recover', '--project', PROJECT, '--session-user', OWNER, '--node', NODE_PINNED, '--expect', manifestOf(b.stage)];
    const r = await talk(b, [['Candidate ledger: ', '\n'], ['Floor: ', '7\n'], ['Pin it as guard-pub-2.pem?', 'yes\n'], ['== recover step 7', 'yes\n'], ['== recover step 9', `${RAN}\n`]], args);
    expect({ code: r.code, left: r.left, err: r.err }, r.out).toEqual({ code: 0, left: '', err: '' });
    expect(calls().slice(from)).toEqual(['-g', SET, QUIET, SET, QUIET, SET, `${WAS} -ixon`, QUIET, SET, WAS]);
    expect(r.out.indexOf(BACK, r.out.indexOf('== recover step 8'))).toBeLessThan(r.out.indexOf('cli.ts recover'));
  });

  test('a stop that also ends the second change to key by key: it is made again before the input is emptied', async () => {
    const { b, calls } = standIn(box(), `case "$1" in
  -g) echo '${WAS}' ;;
  -icanon)
    echo x >> "$0-sets"
    if [ $(($(/usr/bin/wc -l < "$0-sets"))) = 2 ]; then kill -TERM $PPID; kill -TERM $$; fi
    echo '${KEYS}' ;;
  *) echo '${BACK}' ;;
esac`);
    const r = await talk(b, good.slice(0, 3));
    expect({ code: r.code, left: r.left, err: r.err }, r.out).toEqual({ code: 143, left: '', err: 'guard-install: terminated\n' });
    expect(calls()).toEqual(['-g', SET, QUIET, SET, SET, WAS]);
  });

  test.each([2, 3, 5])('an output that closes in step %i: 141, nothing said, the input emptied and the settings given back', async (n) => {
    const { b, calls } = standIn(box(), SILENT);
    const child = startGroup('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin', `TMPDIR=${b.scratch}`, `HOME=${b.root}`, ...DEV_LINES, '/bin/sh', '-c', '"$@"; echo "code=$?" >&2; echo left-begin >&2; /bin/cat >&2', 'sh', '/bin/zsh', '-f', b.installer, ...b.args]);
    const todo = [...good.slice(0, 3), [`== step ${n}`, `${RAN}\n`]] as Steps;
    let [out, err] = ['', ''];
    child.stdout.on('data', (d) => {
      out += d;
      while (todo.length > 0 && out.includes(todo[0]![0])) child.stdin.write(todo.shift()![1]);
      if (todo.length === 0) child.stdout.destroy();
    });
    child.stderr.on('data', (d) => {
      err += d;
      if (err.includes('left-begin\n')) child.stdin.end();
    });
    await new Promise((res) => child.on('close', res));
    expect(err).toBe('code=141\nleft-begin\n');
    expect(calls()).toEqual(['-g', SET, QUIET, SET, WAS]);
  });

  // As when the window is closed, or the program that started it is gone. It ends in well under two seconds; the ten are for a busy machine.
  test.each([
    ['a pipe', 'at the first question', Q_YES, 0],
    ['a pipe', 'at the key', Q_KEY, 2],
    ['a pipe', 'in step 3', '== step 3', 3],
    ['a terminal', 'at the first question', Q_YES, 0],
    ['a terminal', 'at the key', Q_KEY, 2],
    ['a terminal', 'in step 3', '== step 3', 3],
  ] as const)('from %s, the input and both outputs close %s: it ends by itself', async (from, _where, word, answers) => {
    let b = box();
    if (from === 'a terminal') b = standIn(b, SILENT).b;
    else writeFileSync(join(b.prefix, DOWNLOAD), LONG_KEY);
    const child = startGroup('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin', `TMPDIR=${b.scratch}`, `HOME=${b.root}`, ...DEV_LINES, '/bin/zsh', '-f', b.installer, ...b.args]);
    const todo = good.slice(0, answers);
    let [out, closed] = ['', 0];
    const ended = new Promise<number>((res) => child.on('exit', () => res(Date.now())));
    child.stdin.on('error', () => undefined);
    child.stdout.on('data', (d) => {
      out += d;
      while (todo.length > 0 && out.includes(todo[0]![0])) child.stdin.write(todo.shift()![1]);
      if (closed > 0 || todo.length > 0 || !out.includes(word)) return;
      closed = Date.now();
      for (const end of [child.stdin, child.stdout, child.stderr]) end.destroy();
    });
    const at = await Promise.race([ended, new Promise<null>((res) => setTimeout(() => res(null), 30_000))]);
    expect(closed, out).toBeGreaterThan(0);
    expect(at, 'still running').not.toBeNull();
    expect(at! - closed).toBeLessThan(10_000);
  });

  test('^U empties the answer, and wipes what is shown of it', async () => {
    const { b } = standIn(box());
    const r = await talk(b, [[Q_YES, `nope${KILL_LINE}yes\n`], [Q_PATH, `/no/such${KILL_LINE}${DOWNLOAD}\n`], ['found that file', INTERRUPT]]);
    clean(r, 130);
    const back = String.fromCharCode(8);
    expect(r.out).toContain(`${Q_YES}nope${`${back} ${back}`.repeat(4)}yes\n`);
  });

  test('what asks nothing leaves the terminal alone', async () => {
    const { b, calls } = standIn(box());
    for (const args of [['--print-manifest'], ['--bogus'], [...b.args, '--expect', '0'.repeat(64)]]) await talk(b, [], args);
    expect(calls()).toEqual([]);
  });
});

test('from a pipe, input without end is read for 20 seconds after a refusal, not for ever', async () => {
  const b = box();
  const began = Date.now();
  const r = await bash(b, '/usr/bin/yes no | /bin/zsh -f "$@"');
  expect({ status: r.status, err: r.stderr }).toEqual({ status: 1, err: 'guard-install: refused: nothing was done\n' });
  expect(Date.now() - began).toBeGreaterThan(15_000);
});
