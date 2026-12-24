import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, statSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { appendLine, GENESIS_PREV, headOf, readChain } from '../../guard/ledger.ts';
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
/** The names of the undo lists kept in the staging folder. */
const undoFiles = (b: Box) => readdirSync(b.stage).filter((n) => n.startsWith('undo-'));
/** The one undo list that was kept, a file for its owner alone. With the output given: the same list stands there, once, and after it where the file is. */
function keptList(b: Box, out?: string): string {
  const names = undoFiles(b);
  expect(names, out).toEqual([expect.stringMatching(/^undo-[0-9]{10}(-[2-5])?\.txt$/)]);
  const file = join(b.stage, names[0]!);
  expect({ plain: lstatSync(file).isFile(), mode: modeOf(file) }).toEqual({ plain: true, mode: 0o600 });
  const text = readFileSync(file, 'utf8');
  expect(text).toMatch(/^undo: the (install|recovery) stopped part way[^\n]*\n(undo[^\n]*\n)*$/);
  if (out !== undefined) {
    expect(out).toContain(`\n${text}this list is also in ${file}\n`);
    expect(out.match(/stopped part way|^this list /gm)).toHaveLength(2);
  }
  return text;
}
/** Changes one place in the staged installer: `more` comes after the line that begins with `line`, or takes the place of that beginning. */
function change(b: Box, line: string, more: string, how: 'after' | 'instead' = 'after'): void {
  const all = lines(readFileSync(b.installer, 'utf8'));
  const at = all.flatMap((l, i) => (l.startsWith(line) ? [i] : []));
  expect(at, line).toHaveLength(1);
  if (how === 'after') all.splice(at[0]! + 1, 0, more);
  else all[at[0]!] = more + all[at[0]!]!.slice(line.length);
  writeFileSync(b.installer, all.join('\n'));
  const expected = manifestOf(b.stage);
  b.args = b.args.map((a, i) => (b.args[i - 1] === '--expect' ? expected : a));
}
/** Makes it wait two seconds there, so that what a row does then is surely done in time. */
const hold = (b: Box, line: string) => change(b, line, '/bin/sleep 2');
/** Answers what is asked; when `word` is out, closes the output, or with a signal every end and then sends it. The code it ends with, and what it said on the standard error. */
async function closing(b: Box, answers: [wait: string, send: string | NodeJS.Signals][], word: string, signal?: NodeJS.Signals) {
  const child = startGroup('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin', `TMPDIR=${b.scratch}`, `HOME=${b.root}`, ...DEV_LINES, '/bin/zsh', '-f', b.installer, ...b.args]);
  const todo = [...answers];
  let [out, err, closed] = ['', '', false];
  const ended = new Promise<number | null>((res) => child.on('close', res));
  child.stdin.on('error', () => undefined);
  child.stderr.on('data', (d) => (err += d));
  child.stdout.on('data', (d) => {
    out += d;
    while (todo.length > 0 && out.includes(todo[0]![0])) child.stdin.write(todo.shift()![1]);
    if (closed || todo.length > 0 || !out.includes(word)) return;
    closed = true;
    child.stdout.destroy();
    child.stdin.end();
    if (signal === undefined) return;
    child.stderr.destroy();
    child.kill(signal);
  });
  const code = await Promise.race([ended, new Promise<string>((res) => setTimeout(() => res('still running'), 30_000))]);
  expect(closed, out).toBe(true);
  return { code, err };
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
  return { root, put, dump, flag, call, make, paste };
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
    expect(text).toMatch(/\/Library\/Wideawake' \] && .* && \/bin\/rm -rf -- '\.\/acme-shop' \)/);
    expect(text).toMatch(/\/private\/var\/db\/wideawake-guard' \] && .* && \/bin\/rm -rf -- '\.\/acme-shop' \)/);
    expect(text).toMatch(/\/Library' \] && .* && \/bin\/rmdir -- '\.\/Wideawake' \)/);
    expect(text).toMatch(/\/private\/var\/db' \] && .* && \/bin\/rmdir -- '\.\/wideawake-guard' \)/);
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
    const rootRmdir = lines(r.out).filter((l) => l.startsWith('undo: ') && l.includes('rmdir'));
    const removes = (how: string, parent: string, name: string) => (l: string) =>
      l.startsWith(`undo: ( cd -P -- '${join(b.prefix, parent)}' && [ "$(pwd -P)" = '${join(b.prefix, parent)}' ] && `) && l.endsWith(` && /bin/${how} -- './${name}' )`);
    // the existing Library/Wideawake and inbox root are never removed; the project folders made under them are, and a folder
    // above them that this run made goes only when it is empty
    expect(rootRm).toHaveLength(2);
    expect(rootRm.filter(removes('rm -rf', 'Library/Wideawake', PROJECT))).toHaveLength(1);
    expect(rootRm.filter(removes('rm -rf', 'private/var/db/wideawake-guard', PROJECT))).toHaveLength(1);
    expect(rootRmdir).toHaveLength(1);
    expect(rootRmdir.filter(removes('rmdir', 'private/var/db', 'wideawake-guard'))).toHaveLength(1);
    expect(sess.map((l) => l.replace(/^.* && rmdir -- /, ''))).toEqual([join(b.prefix, INBOX), join(b.prefix, INBOX_ROOT, PROJECT)].map((p) => `'${p}'`));
    expect(sess.join('\n')).not.toMatch(/rm -rf/);
    expect(r.out).not.toMatch(/rm(dir| -rf) -- .*Users\/owner(?![/\w.-])/);
    const fresh = run(box(), ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']);
    expect(lines(fresh.out).filter((l) => l.startsWith('undo: ') && l.includes('rmdir')).join('\n')).toContain("/bin/rmdir -- './Wideawake' )");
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

  test('the sessions\' block holds exactly the sessions-side folders this run made, the deepest first, each as an rmdir of the folder that was made', () => {
    /** The lines for `path` and the folders above it, up to `top`. */
    const chain = (b: Box, top: string) => {
      const out: string[] = [];
      for (let p = INBOX; ; p = dirname(p)) {
        const path = join(b.prefix, p);
        out.push(`[ "$(/usr/bin/stat -f %i '${path}')" = ${lstatSync(path).ino} ] && rmdir -- '${path}'`);
        if (p === top) return out;
      }
    };
    // Between the two stands that the guard's home is gone: root's lines come first.
    const home = (b: Box) => join(b.prefix, 'private/var/db/wideawake-guard', PROJECT);
    const block = (b: Box, out: string) => sessBlock(out).map((l) => l.replace(` && [ ! -e '${home(b)}' ] && [ ! -L '${home(b)}' ]`, ''));
    // nothing of the inbox chain existed: the top-most made is the folder under the sessions' home
    const b1 = box();
    const r1 = run(b1, ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']);
    expect(r1.out).toContain('run as yourself, not as root');
    expect(sessBlock(r1.out).every((l) => l.includes(home(b1)))).toBe(true);
    expect(block(b1, r1.out)).toEqual(chain(b1, dirname(INBOX_ROOT)));
    // the inbox root existed
    const b2 = box();
    mkdirSync(join(b2.prefix, INBOX_ROOT), { recursive: true });
    expect(block(b2, run(b2, ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']).out)).toEqual(chain(b2, `${INBOX_ROOT}/${PROJECT}`));
    // only the inbox itself was made
    const b3 = box();
    mkdirSync(join(b3.prefix, INBOX_ROOT, PROJECT), { recursive: true });
    expect(block(b3, run(b3, ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']).out)).toEqual(chain(b3, INBOX));
    // before step 3 nothing was made, so there is no such block
    const r4 = run(box(), ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=3']);
    expect(r4.out).not.toContain('run as yourself');
    expect(sessBlock(r4.out)).toEqual([]);
  });

  test('a root-side folder is removed by name from its parent, after a cd -P and a pwd -P check', () => {
    const b = box();
    const r = run(b, ANSWERS, undefined, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']);
    const rm = rootRm(r.out);
    // Next comes the inode of what this run made there; what follows it are more tests, never another command.
    const form = (parent: string, name: string) => `undo: ( cd -P -- '${parent}' && [ "$(pwd -P)" = '${parent}' ] && [ "$(/usr/bin/stat -f %i './${name}')" = ${lstatSync(join(parent, name)).ino} ] && `;
    for (const parent of ['/Library/Wideawake', '/private/var/db/wideawake-guard']) expect(rm.filter((l) => l.startsWith(form(join(b.prefix, parent), PROJECT))), parent).toHaveLength(1);
    expect(rm).toHaveLength(2);
    for (const l of rm) {
      const m = /^undo: \( cd -P -- '([^']+)' && \[ "\$\(pwd -P\)" = '([^']+)' \] && \[ "\$\(\/usr\/bin\/stat -f %i '\.\/[^/']+'\)" = [0-9]+ \] && (.*) && \/bin\/rm -rf -- '\.\/[^/']+' \)$/.exec(l);
      expect(m, l).not.toBeNull();
      expect(m![2]).toBe(m![1]);
      expect(m![3], l).not.toMatch(/\b(rm|mv|rmdir|chmod|chown|dscl|launchctl)\b/);
    }
  });

  test('the root-side removal line works on a physical path, and refuses when the parent has become a link', () => {
    const b = box();
    const real = realpathSync(b.prefix);
    const args = b.args.map((a, i) => (b.args[i - 1] === '--prefix' ? real : a));
    const r = run(b, ANSWERS, args, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=5']);
    // The two lines of root's side under /Library: the project's folder, and then the one above it.
    const both = rootBlock(r.out).filter((l) => l.startsWith(`undo: ( cd -P -- '${join(real, 'Library')}`));
    expect(both.map((l) => l.replace(/^.* && \/bin\//, ''))).toEqual([`rm -rf -- './${PROJECT}' )`, "rmdir -- './Wideawake' )"]);
    const pair = both.map((l) => l.slice('undo: '.length));
    // the parent swapped for a link: refused, nothing removed
    const lib = join(real, 'Library');
    const moved = join(real, 'Library-moved');
    spawnSync('/bin/mv', [lib, moved]);
    symlinkSync(moved, lib);
    for (const cmd of pair) expect(spawnSync('/bin/sh', ['-c', cmd], { encoding: 'utf8' }).status, cmd).not.toBe(0);
    expect(existsSync(join(moved, 'Wideawake', PROJECT))).toBe(true);
    // put back: they remove the folder
    unlinkSync(lib);
    spawnSync('/bin/mv', [moved, lib]);
    for (const cmd of pair) {
      const ok = spawnSync('/bin/sh', ['-c', cmd], { encoding: 'utf8' });
      expect(ok.status, ok.stderr).toBe(0);
    }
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
    expect(r.out).toMatch(/^undo: \( cd -P -- '([^']*\/Library\/Wideawake\/acme-shop)' && \[ "\$\(pwd -P\)" = '\1' \] && \[ ! -e '\.\/guard' \] && \[ ! -L '\.\/guard' \] && \/bin\/mv -n -- '\.\/guard\.before-recover-\d+' '\.\/guard' \)$/m);
    const u = lines(r.out).filter((l) => l.startsWith('undo:'));
    expect(u.findIndex((l) => l.includes("rm -rf -- './guard'"))).toBeGreaterThan(-1);
    expect(u.findIndex((l) => l.includes("rm -rf -- './guard'"))).toBeLessThan(u.findIndex((l) => l.includes("mv -n -- './guard.before-recover-")));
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

  test('^C in a step: the undo list is kept in a file too, and is printed once', async () => {
    const { b } = standIn(box(), undefined, '[ "$n" != 1 ] || { kill -INT $PPID; kill -INT $$; }');
    const r = await talk(b, good.slice(0, 3));
    clean(r, 130);
    expect(r.err).toBe('guard-install: interrupted\n');
    expect(keptList(b, r.out)).toContain('undo: the install stopped part way');
  });

  test('one signal after the other while it stops: one word, one list, one file', async () => {
    const { b } = standIn(box(), undefined, '[ "$n" != 1 ] || { ( i=0; while [ $i -lt 60 ] && kill -INT $PPID; do i=$((i + 1)); /bin/sleep 0.02; done ) > /dev/null 2>&1 & }');
    const r = await talk(b, good.slice(0, 3));
    clean(r, 130);
    expect(r.err).toBe('guard-install: interrupted\n');
    keptList(b, r.out);
  });

  test.each([3, 7])('an output that closes in step %i leaves the undo list in a file, and the settings are given back', async (n) => {
    const { b, calls } = standIn(box(), SILENT);
    hold(b, `step ${n} `);
    expect(await closing(b, good.slice(0, 3), `== step ${n}`)).toEqual({ code: 141, err: '' });
    expect(keptList(b).includes('make a new App key at GitHub')).toBe(n === 7);
    expect(calls()).toEqual(['-g', SET, QUIET, SET, WAS]);
  });

  test('the terminal goes away in a step, with the signal for it: 129, and the undo list is in a file', async () => {
    const { b, calls } = standIn(box(), SILENT);
    hold(b, 'step 3 ');
    expect((await closing(b, good.slice(0, 3), '== step 3', 'SIGHUP')).code).toBe(129);
    expect(keptList(b)).toContain('undo: the install stopped part way');
    expect(calls().at(-1)).toBe(WAS);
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

describe('the undo list is kept in a file beside the code', () => {
  const Q_KEY = 'App key (hidden';
  const toKey: [string, string][] = [['Type yes: ', 'yes\n'], ['Path of the downloaded App key file', `${DOWNLOAD}\n`], [Q_KEY, APP_KEY]];
  const failAt = (b: Box, n: number, args = b.args, input = ANSWERS) => run(b, input, args, [`WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=${n}`]);
  const recovery = (b: Box) => ['--dry-run', '--prefix', b.prefix, '--recover', '--project', PROJECT, '--session-user', OWNER, '--node', NODE_PINNED, '--expect', manifestOf(b.stage)];
  const NOT_KEPT = /^this list could not be written to a file/gm;

  test.each([3, 8, 10])('a refusal in step %i: the list as it is printed, for root alone, with nothing secret in it', (n) => {
    const b = box();
    const r = failAt(b, n);
    expect(r).toMatchObject({ code: 1, err: 'guard-install: injected failure (dry run test)\n' });
    const text = keptList(b, r.out);
    expect(text).toMatch(new RegExp(`dscl . -delete \\S+/${GUARD_USER};`));
    // Neither key, whole or in part, nor where the download lay.
    for (const line of [...APP_KEY.trimEnd().split('\n'), SENTINEL.slice(0, 8), 'PRIVATE KEY', '<signing-key', 'Downloads']) expect(text).not.toContain(line);
  });

  test('a good run leaves none, and neither does a stop before step 2', () => {
    const b = box();
    for (const r of [run(b, 'no\n'), failAt(b, 1), run(b, `yes\n${DOWNLOAD}\nnot a key\n`)]) {
      expect(r.code).toBe(1);
      expect(r.out).not.toMatch(/^(undo|this list)/m);
    }
    expect(undoFiles(b)).toEqual([]);
    const good = run(b, ANSWERS);
    expect(good.code, good.err).toBe(0);
    expect(good.out).not.toMatch(/^(undo|this list)/m);
    expect(undoFiles(b)).toEqual([]);
  });

  test('a recovery: refused at its first step, or without the yes', () => {
    for (const [n, input] of [[1, 'local\n7\n'], [99, 'local\n7\nno\n']] as const) {
      const b = box();
      expect(run(b, ANSWERS).code).toBe(0);
      const r = failAt(b, n, recovery(b), input);
      expect(r.code).toBe(1);
      const text = keptList(b, r.out);
      expect(text).toContain('undo: the recovery stopped part way');
      expect(text).toContain('launchctl bootstrap system');
    }
  });

  /** The names a list can have in the next two minutes, up to the last of the few that are tried. */
  const taken = (b: Box, last: number, put: (path: string) => void) => {
    const now = Math.floor(Date.now() / 1000);
    const names = Array.from({ length: 120 }, (_, i) => Array.from({ length: last }, (_, k) => `undo-${now + i}${k === 0 ? '' : `-${k + 1}`}.txt`)).flat().sort();
    for (const n of names) put(join(b.stage, n));
    return names;
  };
  test.each([['a file', 1, '-2'], ['a file', 3, '-4'], ['a link', 1, '-2']] as const)('%s of that name that is there already is left as it is, and the next name is taken (%i there)', (kind, last, next) => {
    const b = box();
    const elsewhere = join(b.scratch, 'elsewhere');
    const names = taken(b, last, (path) => (kind === 'a file' ? writeFileSync(path, 'keep me\n') : symlinkSync(elsewhere, path)));
    const r = failAt(b, 3);
    expect(r.code).toBe(1);
    const added = undoFiles(b).filter((n) => !names.includes(n));
    expect(added).toEqual([expect.stringMatching(new RegExp(`^undo-[0-9]{10}${next}\\.txt$`))]);
    const file = join(b.stage, added[0]!);
    expect(r.out).toContain(`\n${readFileSync(file, 'utf8')}this list is also in ${file}\n`);
    if (kind === 'a file') for (const n of names) expect(readFileSync(join(b.stage, n), 'utf8')).toBe('keep me\n');
    else expect(existsSync(elsewhere)).toBe(false);
  });

  /** The list stands on the output once, and a line says that it is in no file. */
  function onlyPrinted(b: Box, r: ReturnType<typeof run>): void {
    expect(r).toMatchObject({ code: 1, err: 'guard-install: injected failure (dry run test)\n' });
    expect(r.out).toMatch(/\nundo: the install stopped part way[^\n]*\n(undo[^\n]*\n)+this list could not be written to a file: keep what stands here\n$/);
    expect(r.out.match(/stopped part way|^this list /gm)).toHaveLength(2);
    expect(undoFiles(b)).toEqual([]);
  }

  test('every name that is tried is there already: the list is only printed, and nothing is written over', () => {
    const b = box();
    const names = taken(b, 5, (path) => writeFileSync(path, 'keep me\n'));
    const r = failAt(b, 3);
    expect(r).toMatchObject({ code: 1, err: 'guard-install: injected failure (dry run test)\n' });
    expect(r.out.match(NOT_KEPT)).toHaveLength(1);
    expect(undoFiles(b).sort()).toEqual(names);
    for (const n of names) expect(readFileSync(join(b.stage, n), 'utf8')).toBe('keep me\n');
  });

  test.skipIf(process.getuid!() === 0)('a folder that cannot be written: a line says so, and the list is printed as before', () => {
    const b = box();
    chmodSync(b.stage, 0o555);
    onlyPrinted(b, failAt(b, 3));
  });

  test('a write that was cut short, as on a full disk: the part is taken away, and a line says that there is no file', () => {
    const b = box();
    change(b, '  print -r -u $fd -- $UNDO', '  print -r -u $fd -- ${UNDO[1,60]}', 'instead');
    onlyPrinted(b, failAt(b, 3));
  });

  test('a dry run writes no list outside the prefix', () => {
    const b = box();
    const outside = join(realpathSync(b.root), 'elsewhere');
    // The code checks refuse an installer that lies there. This copy leaves them out.
    const installer = stageTree(outside);
    const copy: Box = { ...b, stage: outside, installer };
    change(copy, 'code_checks() {', 'code_checks() { return 0; ', 'instead');
    onlyPrinted(copy, failAt(copy, 3));
    expect(undoFiles(b)).toEqual([]);
  });

  test('a signal while the list is made does not cut it', () => {
    const [b, whole] = [box(), box()];
    change(b, '  for u in $MADE_USERS; do', '  kill -INT $sysparams[pid]\n  for u in $MADE_USERS; do', 'instead');
    const last = (r: ReturnType<typeof run>) => r.out.split('undo: the install stopped')[1]!.split('this list')[0]!.split('\n').length;
    const r = failAt(b, 8);
    keptList(b, r.out);
    expect(last(r)).toBe(last(failAt(whole, 8)));
  });

  test.each([3, 7])('from a pipe, an output that closes in step %i: 141, nothing said, and the list is in the file', async (n) => {
    const b = box();
    hold(b, `step ${n} `);
    expect(await closing(b, toKey, `== step ${n}`)).toEqual({ code: 141, err: '' });
    expect(keptList(b).includes('make a new App key at GitHub')).toBe(n === 7);
  });

  test('from a pipe, an output that closes in step 1, or after the last act of a good run: 141, and no list', async () => {
    const early = box();
    hold(early, 'step 1 ');
    expect(await closing(early, [], '== step 1')).toEqual({ code: 141, err: '' });
    expect(undoFiles(early)).toEqual([]);
    const late = box();
    hold(late, 'priv $LAUNCHCTL bootstrap system $PFX$PLIST');
    expect(await closing(late, [...toKey, ['Type the hash of main', `${MAIN}\n`]], 'launchctl bootstrap system')).toEqual({ code: 141, err: '' });
    expect(undoFiles(late)).toEqual([]);
  });

  const STOP = 'kill -TERM $$';
  const STOPPED = { code: 143, err: 'guard-install: terminated\n' };
  const LAST = 'priv $LAUNCHCTL bootstrap system $PFX$PLIST';

  test('a signal while the daemon is started is too late: the install is whole, and there is no list', () => {
    const b = box();
    change(b, LAST, STOP);
    const r = run(b, ANSWERS);
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(r.out).toMatch(/\ndone\n$/);
    expect(undoFiles(b)).toEqual([]);
  });

  test('the same at the end of a recovery', () => {
    const b = box();
    expect(run(b, ANSWERS).code).toBe(0);
    change(b, `  ${LAST}`, STOP);
    const r = run(b, 'local\n7\nyes\n', recovery(b));
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(r.out).toContain('\nrecovered. ');
    expect(undoFiles(b)).toEqual([]);
  });

  test('a daemon that does not start still gives the list', () => {
    const b = box();
    change(b, LAST, "/usr/bin/false || die 'failed: launchctl'", 'instead');
    const r = run(b, ANSWERS);
    expect(r).toMatchObject({ code: 1, err: 'guard-install: failed: launchctl\n' });
    expect(keptList(b, r.out)).toContain('launchctl bootout system/');
  });

  // ---- a recovery: the list says what was done, and to follow it loses nothing -------------------
  const GUARD_HOME = `private/var/db/wideawake-guard/${PROJECT}`;
  const ours = (b: Box) => join(b.prefix, 'Library/Wideawake', PROJECT);
  const program = (b: Box) => Object.fromEntries(readdirSync(join(ours(b), 'guard')).sort().map((n) => [n, readFileSync(join(ours(b), 'guard', n), 'utf8')]));
  /** A made-up Mac with the guard installed, an older program than the staged one, and a signing key. */
  function older(): Box {
    const b = box();
    expect(run(b, ANSWERS).code).toBe(0);
    chmodSync(join(ours(b), 'guard'), 0o755);
    writeFileSync(join(ours(b), 'guard/only-in-the-older.ts'), 'made up\n');
    chmodSync(join(ours(b), 'guard'), 0o555);
    writeFileSync(join(b.prefix, GUARD_HOME, 'guard-key.pem'), 'the old key\n');
    return b;
  }
  const recover = (b: Box) => run(b, 'local\n7\nyes\n', recovery(b));
  /** Runs the lines of a list that touch the made-up folders of root, in their order, by the physical path, as on a real Mac: the lines refuse one with a link in it. */
  function follow(b: Box, text: string): void {
    // Root needs no write bit to take a closed folder away.
    if (existsSync(ours(b))) for (const n of readdirSync(ours(b))) if (n.startsWith('guard')) unlock(join(ours(b), n));
    const todo = lines(text).filter((l) => [`( cd -P -- '`, '/bin/mv -n ', '/bin/chmod 555 '].some((act) => l.startsWith(`undo: ${act}${b.prefix}/`))).map((l) => l.slice('undo: '.length).replaceAll(b.prefix, realpathSync(b.prefix)));
    for (const cmd of todo) spawnSync('/bin/sh', ['-c', cmd], { encoding: 'utf8' });
  }

  test.each([
    ['before the installed program is moved', '  [[ -d $PFX$GUARDDIR && ! -L $PFX$GUARDDIR ]] || die'],
    ['when the move is noted and not done', '  CODE_ASIDE=$aside'],
    ['right after it is moved', '  run $MV -n $PFX$GUARDDIR '],
    ['when the new folder is made', '  run $MKDIR -m 755 $PFX$GUARDDIR'],
    ['when the new program is in it', '  install_program $GUARDDIR'],
  ])('a recovery that stops %s: the list gives the older program back, also when it is followed twice', (_when, line) => {
    const b = older();
    const before = program(b);
    change(b, line, STOP);
    const r = recover(b);
    expect(r).toMatchObject(STOPPED);
    const text = keptList(b, r.out);
    for (const time of ['once', 'twice']) {
      follow(b, text);
      expect(program(b), time).toEqual(before);
      expect(readdirSync(ours(b)).filter((n) => n.startsWith('guard')), time).toEqual(['guard']);
    }
  });

  test('a recovery that finds the name for the older program taken: the list leaves both as they are', () => {
    const b = older();
    const before = program(b);
    const now = Math.floor(Date.now() / 1000);
    for (let i = 0; i < 120; i++) mkdirSync(join(ours(b), `guard.before-recover-${now + i}`));
    const r = recover(b);
    expect(r.err).toContain('already exists');
    const text = keptList(b, r.out);
    expect(text).not.toMatch(/rm -rf|mv -n/);
    follow(b, text);
    expect(program(b)).toEqual(before);
  });

  const KEY_LINES = /^undo: .*guard-key\.pem.*$/gm;
  const KEY_MOVE = '    asguard $MV -n $GHOME/guard-key.pem ';
  test('a recovery that stops right after the old key was moved: the list has the line that puts it back, with the name it has', () => {
    const b = older();
    change(b, KEY_MOVE, `/bin/mv $PFX$GHOME/guard-key.pem $PFX\${KEY_ASIDE:-$GHOME/guard-key.pem.lost-$EPOCHSECONDS}\n${STOP}`);
    const r = recover(b);
    expect(r).toMatchObject(STOPPED);
    const name = readdirSync(join(b.prefix, GUARD_HOME)).find((n) => n.startsWith('guard-key.pem.lost-'));
    expect(name).toBeDefined();
    expect(cmds(r.out).at(-1)).toBe(`+ /usr/bin/sudo -u ${GUARD_USER} /bin/mv -n /${GUARD_HOME}/guard-key.pem /${GUARD_HOME}/${name}`);
    // One line, with that name; what it moves it moves with -n, so it writes over nothing.
    const key = join(b.prefix, GUARD_HOME, 'guard-key.pem');
    const old = join(b.prefix, GUARD_HOME, name!);
    const put = keptList(b, r.out).match(KEY_LINES);
    expect(put).toHaveLength(1);
    expect(put![0]!.startsWith(`undo: ( k='${key}'; o='${old}'; if [ -f "$o" ] && `), put![0]).toBe(true);
    expect(put![0]).toContain(`; [ ! -e "$k" ] && [ ! -L "$k" ] && /usr/bin/sudo -u ${GUARD_USER} /bin/mv -n "$o" "$k"; else echo 'not put back: `);
    expect(put![0]!.match(/\/bin\/mv \S+/g)).toEqual(['/bin/mv -n', '/bin/mv -n']);
  });

  test('a recovery whose old key was not moved: the list has no line for it', () => {
    const b = older();
    change(b, '    KEY_ASIDE=', STOP);
    const r = recover(b);
    expect(r).toMatchObject(STOPPED);
    expect(keptList(b, r.out)).not.toMatch(KEY_LINES);
  });

  test('a recovery that finds the name for the old key taken stops, and the list does not put that other key back', () => {
    const b = older();
    const now = Math.floor(Date.now() / 1000);
    for (let i = 0; i < 120; i++) writeFileSync(join(b.prefix, GUARD_HOME, `guard-key.pem.lost-${now + i}`), 'another key\n');
    const r = recover(b);
    expect(r).toMatchObject({ code: 1, err: expect.stringMatching(/guard-key\.pem\.lost-[0-9]+ already exists\n$/) });
    expect(keptList(b, r.out)).not.toMatch(KEY_LINES);
  });

  /** `older`, with public keys that are ones: the pinned one, and the one this recovery makes. */
  function withKeys(): { b: Box; pins: string; load: () => string[]; fresh: string } {
    const b = older();
    const pins = join(realpathSync(b.prefix), 'Library/Wideawake', PROJECT, 'pins');
    const [first, second] = [testKeyPair().publicKey, testKeyPair().publicKey];
    chmodSync(join(pins, 'guard-pub.pem'), 0o644);
    writeFileSync(join(pins, 'guard-pub.pem'), first.export({ type: 'spki', format: 'pem' }));
    chmodSync(join(pins, 'guard-pub.pem'), 0o444);
    writeFileSync(join(b.root, 'fresh.pem'), second.export({ type: 'spki', format: 'pem' }));
    change(b, "    pub='<signing-key public, recovered>'", `    pub=$(<${b.root}/fresh.pem)`, 'instead');
    // As the daemon loads them, but for the owner, which is the one who runs this.
    const load = () => loadPins(pins, { strict: true, rootUid: process.getuid!() }).guardPubs.map((k) => fingerprint(k));
    expect(load()).toEqual([fingerprint(first)]);
    return { b, pins, load, fresh: fingerprint(second) };
  }
  const WRITE = '  ( setopt no_clobber; print -r -- $pub > ';
  const cut = (then: string) => `  ( setopt no_clobber; trap '${then}exit 1' EXIT; print -r -- \${pub[1,40]} > `;
  test.each([
    ['when the pins folder is opened', '  run $CHMOD 755 $PFX$PINS', STOP, 'after', false],
    ['in the middle of the write', WRITE, cut(`${STOP}; `), 'instead', false],
    ['at a write that was cut short', WRITE, cut(''), 'instead', false],
    ['when the key is written', WRITE, STOP, 'after', false],
    ['when it has its owner', '  priv $CHOWN root:wheel $PFX$', STOP, 'after', false],
    ['when it has its mode', '  run $CHMOD 444 $PFX$', STOP, 'after', false],
    ['when the move to its name is noted', '  PINNED=$pinf', STOP, 'after', false],
    ['when it has its name', '  $MV -n $PFX$new $PFX$pinf', STOP, 'after', true],
    ['when the folder is closed again', '  run $CHMOD 555 $PFX$PINS', STOP, 'after', true],
  ] as const)('a recovery that stops in step 6, %s: after the list is followed the guard takes its pins', (_when, line, more, how, pinned) => {
    const { b, load, fresh } = withKeys();
    change(b, line, more, how);
    const r = recover(b);
    expect(r.code).toBe(more === cut('') ? 1 : 143);
    const text = keptList(b, r.out);
    expect(text.includes('guard-pub-2.pem stays pinned and unused')).toBe(pinned);
    const at = (word: string) => lines(text).findIndex((l) => l.includes(word));
    if (at('/bin/chmod 555 ') >= 0) expect(at('/bin/chmod 555 ')).toBeLessThan(at('launchctl bootstrap'));
    follow(b, text);
    expect(load()).toHaveLength(pinned ? 2 : 1);
    if (pinned) expect(load()[1]).toBe(fresh);
    // And a later recovery pins its key.
    copyFileSync(INSTALLER, b.installer);
    const third = testKeyPair().publicKey;
    writeFileSync(join(b.root, 'fresh.pem'), third.export({ type: 'spki', format: 'pem' }));
    change(b, "    pub='<signing-key public, recovered>'", `    pub=$(<${b.root}/fresh.pem)`, 'instead');
    expect(recover(b)).toMatchObject({ code: 0, err: '' });
    expect(load()[pinned ? 2 : 1]).toBe(fingerprint(third));
  });

  test('a recovery to the end pins the key, closed and whole, and leaves nothing beside it', () => {
    const { b, pins, load, fresh } = withKeys();
    writeFileSync(join(b.root, 'left'), 'left by a run that was ended by force\n');
    chmodSync(pins, 0o755);
    copyFileSync(join(b.root, 'left'), join(pins, '.new-pin'));
    expect(load).toThrow(/mode 555/);
    chmodSync(pins, 0o555);
    expect(load()).toHaveLength(1);
    expect(recover(b)).toMatchObject({ code: 0, err: '' });
    expect(load()[1]).toBe(fresh);
    expect(readdirSync(pins).sort()).toEqual(['check-runner', 'dashboard-keys.pem', 'guard-pub-2.pem', 'guard-pub.pem', 'pins.json']);
  });

  test('a pin of that name that another made meanwhile is left as it is, and the list does not call it the new key', () => {
    const { b, pins } = withKeys();
    change(b, '  PINNED=$pinf', 'print other > $PFX$pinf');
    const r = recover(b);
    expect(r).toMatchObject({ code: 1, err: expect.stringContaining('could not be written new') });
    expect(readFileSync(join(pins, 'guard-pub-2.pem'), 'utf8')).toBe('other\n');
    expect(keptList(b, r.out)).not.toMatch(/guard-pub-2\.pem/);
  });

  test('what the list says of the pinned key: unused before step 8, open while the guard recovers, its key after that', () => {
    const said = [7, 8, 9].map((n) => {
      const b = older();
      const text = keptList(b, run(b, 'local\n7\nyes\n', recovery(b), [`WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=${n}`]).out);
      return lines(text).filter((l) => l.includes('guard-pub-2.pem')).map((l) => l.replace(/\/.*\//, ''));
    });
    expect(said).toEqual([
      ['undo: (the new guard-pub-2.pem stays pinned and unused: a pinned key is never removed; a later --recover pins the next number)'],
      ['undo: (the new guard-pub-2.pem stays pinned: a pinned key is never removed; a later --recover pins the next number)'],
      ["undo: (the new guard-pub-2.pem is the guard's key now, and stays pinned)"],
    ]);
  });

  test("a recovery that stops while the guard's own recover runs, or right after it: the list first says how to see whether it was done", () => {
    const b = older();
    change(b, '  show $SUDO -u $GUARD_USER $ENV -i PATH=$SAFE_PATH HOME=$GHOME $NODE_FS $GUARDDIR/cli.ts recover ', STOP);
    // A fingerprint has the form of a real one here, since it is looked for in a real line.
    const { privateKey, publicKey } = testKeyPair();
    const print = fingerprint(publicKey);
    change(b, "    fingerprint='<signing-key fingerprint>'", `    fingerprint=${print}`, 'instead');
    const r = recover(b);
    expect(r).toMatchObject(STOPPED);
    const text = lines(keptList(b, r.out));
    const look = /^undo: \(first look whether the guard has recovered already: (\/usr\/bin\/sudo -u _guard_acme-shop (\/usr\/bin\/grep .*\/ledger\.jsonl))\. If that prints a line, .* leave the key and the program as they are, and run only the last of these commands.*\)$/.exec(text[1]!);
    expect(look, text[1]).not.toBeNull();
    expect(text.at(-2)).toMatch(/^undo: \/bin\/launchctl bootstrap system /);
    // The command, on a ledger whose last line hands it to that key, and on one before that.
    const ledger = join(b.scratch, 'ledger.jsonl');
    const old = testKeyPair();
    const first = { seq: 0, prev: GENESIS_PREV, project: PROJECT, kind: 'install' as const, old: '', new: MAIN, ids: [], time: 1 };
    appendLine(ledger, old.privateKey, first);
    const found = () => spawnSync('/bin/sh', ['-c', look![2]!.replace(/'?\/private\/[^ ]*ledger\.jsonl'?$/, ledger)], { encoding: 'utf8' }).stdout;
    expect(found()).toBe('');
    const inForce = fingerprint(old.publicKey);
    appendLine(ledger, privateKey, { ...first, seq: 1, prev: headOf([first]), kind: 'key', old: inForce, new: print, time: 2 }, { inForce });
    expect(lines(found().trimEnd())).toHaveLength(1);
  });

  test('before that step, and once the guard has recovered, the list has no such line; then it leaves key and program alone', () => {
    const early = older();
    const r = run(early, 'local\n7\nyes\n', recovery(early), ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=7']);
    expect(keptList(early, r.out)).not.toContain('first look');
    const late = older();
    const text = keptList(late, run(late, 'local\n7\nyes\n', recovery(late), ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=9']).out);
    expect(text).not.toMatch(/first look|rm -rf|mv -/);
    expect(text).toContain('launchctl bootstrap system');
  });

  // ---- what was just being made when it stopped ------------------------------------------------
  /** A stand-in for mkdir: at its nth call it makes the folder, or another program does, and then the installer is stopped. */
  function mkdirStops(b: Box, nth: number, who: 'it' | 'another' | 'nobody'): void {
    const tool = join(b.root, 'mkdir');
    const act = { it: '/bin/mkdir "$@"; code=0', another: 'for p; do :; done; /bin/mkdir "$p"; echo theirs > "$p/theirs"; code=1', nobody: 'code=1' }[who];
    writeFileSync(tool, `#!/bin/sh\necho x >> '${b.root}/mkdirs'\nif [ $(($(/usr/bin/wc -l < '${b.root}/mkdirs'))) = ${nth} ]; then ${act}; kill -TERM $PPID; exit $code; fi\nexec /bin/mkdir "$@"\n`, { mode: 0o755 });
    const src = readFileSync(b.installer, 'utf8').split(' MKDIR=/bin/mkdir ');
    expect(src).toHaveLength(2);
    writeFileSync(b.installer, src.join(` MKDIR=${tool} `));
    // No other change: this gives the new hash.
    change(b, '# Sourced by a test', '# made up');
  }
  const made = (text: string, name: string) => lines(text).filter((l) => l.includes(name) && /\brm(dir)?\b/.test(l));

  test('a folder of root that was just made when it stopped is on the list, and the line takes it away', () => {
    const b = box();
    mkdirStops(b, 1, 'it');
    const r = run(b, ANSWERS);
    expect(r).toMatchObject(STOPPED);
    expect(existsSync(join(b.prefix, 'Library/Wideawake'))).toBe(true);
    const text = keptList(b, r.out);
    expect(made(text, 'Wideawake')).toHaveLength(1);
    follow(b, text);
    expect(existsSync(join(b.prefix, 'Library/Wideawake'))).toBe(false);
  });

  test.each(['nobody', 'another'] as const)('a folder of root that %s made at that moment: following the list takes nothing away', (who) => {
    const b = box();
    mkdirStops(b, 1, who);
    const r = run(b, ANSWERS);
    expect(r).toMatchObject(STOPPED);
    const text = keptList(b, r.out);
    if (who === 'nobody') expect(made(text, 'Wideawake')).toEqual([]);
    follow(b, text);
    expect(existsSync(join(b.prefix, 'Library/Wideawake/theirs'))).toBe(who === 'another');
  });

  test.each([["the first folder on the sessions' side", `Users/${OWNER}/Shared`, false], ['the inbox', INBOX.slice(1), true]] as const)('%s, just made when it stopped, or made by another program: a line that takes away only an empty folder', (_which, rel, parent) => {
    for (const who of ['it', 'another', 'nobody'] as const) {
      const b = box();
      if (parent) mkdirSync(join(b.prefix, INBOX_ROOT, PROJECT), { recursive: true });
      mkdirStops(b, 11, who);
      const r = run(b, ANSWERS);
      expect(r, who).toMatchObject(STOPPED);
      const path = join(b.prefix, rel);
      expect(existsSync(path), who).toBe(who !== 'nobody');
      const own = lines(keptList(b, r.out)).filter((l) => l.startsWith('undo as yourself: ')).map((l) => l.slice('undo as yourself: '.length));
      expect(own, who).toEqual(who === 'nobody' ? [] : [`[ "$(/usr/bin/stat -f %i '${path}')" = ${lstatSync(path).ino} ] && rmdir -- '${path}'`]);
      for (const cmd of own) spawnSync('/bin/sh', ['-c', cmd]);
      expect(existsSync(path), who).toBe(who === 'another');
    }
  });

  // The functions alone, with the stop that the program itself would make.
  const TRAP = "trap 'undo_list; exit 143' TERM";
  test('an entry that was just given when it stopped is on the list', () => {
    const d = directory();
    const tool = join(makeTmp('guard-install-chmod'), 'chmod');
    writeFileSync(tool, '#!/bin/sh\nkill -TERM $PPID\n', { mode: 0o755 });
    const r = d.call(`STAGE=4 CHMOD=${tool}\n${TRAP}\nacl_add search /made/up`);
    expect(r.code, r.err).toBe(143);
    expect(lines(r.out)).toContain(`undo: ${tool} -a 'user:${GUARD_USER} allow search' /made/up`);
  });

  test.each(['Groups', 'Users'] as const)('an account that was just made when it stopped, with no id yet: its line says to look, and deletes nothing (%s)', (kind) => {
    const d = directory();
    const tool = join(makeTmp('guard-install-dscl-stop'), 'dscl');
    writeFileSync(tool, `#!/bin/sh\n"$REAL" "$@"; code=$?\n[ "$2 $3 $4" != '-create /${kind}/${GUARD_USER} ' ] || kill -TERM $PPID\nexit $code\n`, { mode: 0o755 });
    const r = d.call(`export REAL=$DSCL\nDSCL=${tool}\n${TRAP}\nmake_user "$@"`, GUARD_USER, '499', '/private/var/empty', 'Wideawake guard');
    expect(r.code, r.err).toBe(143);
    const before = d.dump();
    expect(Object.keys(before)).toContain(`${kind}/${GUARD_USER}`);
    const line = r.undo.filter((l) => l.includes(`/${kind}/`));
    expect(line).toHaveLength(1);
    const p = spawnSync('/bin/sh', ['-c', line[0]!], { encoding: 'utf8', env: { REAL: join(d.root, 'dscl'), PATH: '/usr/bin:/bin' } });
    expect(p.stdout).toContain('not deleted');
    expect(d.dump()).toEqual(before);
  });

  test('from a pipe, the hash of the code to an output that is closed gives 141', async () => {
    const r = await bash(box(), '{ /bin/sleep 1; /bin/zsh -f "$1" --print-manifest; echo "code=$?" >&2; } | :');
    expect(r.stderr).toBe('code=141\n');
  });
});

// A list can be pasted long after its run stopped: after a later install or recovery, in part, or twice. These rows
// look at the disk only, so that they do not bind how a list says it.
describe('a list that is pasted late', () => {
  const LONG = 180_000;
  const HOME_DIR = 'private/var/db/wideawake-guard';
  const GHOME = `${HOME_DIR}/${PROJECT}`;
  const PROGRAM = `Library/Wideawake/${PROJECT}/guard`;
  const PLIST_REL = `Library/LaunchDaemons/local.wideawake.guard.${PROJECT}.plist`;
  const failAt = (b: Box, n: number) => run(b, ANSWERS, b.args, [`WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=${n}`]);
  const recovery = (b: Box) => ['--dry-run', '--prefix', b.prefix, '--recover', '--project', PROJECT, '--session-user', OWNER, '--node', NODE_PINNED, '--expect', manifestOf(b.stage)];
  const recover = (b: Box, env: string[] = []) => run(b, 'local\n7\nyes\n', recovery(b), env);
  const STOP = 'kill -TERM $$';
  const at = (b: Box, rel: string) => join(b.prefix, rel);

  /** Stand-ins for what would reach the real Mac: dscl with its own records, and two programs that only write down what they were given. */
  const made = new WeakMap<Box, { d: ReturnType<typeof directory>; launchctl: string; chmod: string; log: (name: 'launchctl' | 'chmod') => string }>();
  function tools(b: Box) {
    let t = made.get(b);
    if (t !== undefined) return t;
    const tool = (name: string) => {
      const file = join(b.root, `stand-in-${name}`);
      writeFileSync(file, `#!/bin/sh\necho "$@" >> '${join(b.root, `log-${name}`)}'\n`, { mode: 0o755 });
      return file;
    };
    const log = (name: string) => (existsSync(join(b.root, `log-${name}`)) ? readFileSync(join(b.root, `log-${name}`), 'utf8') : '');
    t = { d: directory(), launchctl: tool('launchctl'), chmod: tool('chmod'), log };
    made.set(b, t);
    return t;
  }

  /** The commands of a list, root's and then the sessions', ready to run in the box. It throws, before any of them runs, when one could reach the real Mac. */
  function commands(b: Box, text: string): string[] {
    const t = tools(b);
    const real = realpathSync(b.prefix);
    return lines(text)
      .slice(1)
      .flatMap((l) => (/^undo( as yourself)?: /.test(l) ? [l.replace(/^undo( as yourself)?: /, '')] : []))
      // Lines that are only words.
      .filter((c) => !/^\([A-Za-z]/.test(c) && !c.startsWith('the '))
      .map((c) => {
        const s = c
          .split(real).join('§').split(b.prefix).join('§')
          // Some lines name the guard's home with no prefix in a dry run.
          .replace(/(?<!§)\/private\/var\/db\/wideawake-guard\//g, '§/private/var/db/wideawake-guard/')
          .replace(/\/usr\/bin\/sudo -u _guard_[a-z0-9-]+ /g, '')
          .split('/usr/bin/dscl').join(t.d.root + '/dscl')
          .split('/bin/launchctl').join(t.launchctl)
          .split('/bin/chmod -a').join(`${t.chmod} -a`);
        // The names of records, which only the stand-in of dscl is given.
        const rest = s.replace(/(\. -(?:read|delete) '?|not deleted: )\/(?:Users|Groups)\/_(?:guard|check)_[a-z0-9-]+/g, '$1');
        if (/(?<![\w.§-])\/(Library|private\/var\/db|Users)(?![\w-])|\bsudo\b|\/usr\/bin\/dscl|\/bin\/launchctl|\/\.\.|~|\$HOME/.test(rest)) throw new Error(`not run, it could reach outside the box: ${c}`);
        return s.split('§').join(real);
      });
  }

  /** Runs as root would: a closed folder is open to it. What was opened here is closed again after. */
  function asRoot(dir: string, act: () => void): void {
    const modes = new Map<number, number>();
    const walk = (d: string, each: (path: string, ino: number, mode: number) => void) => {
      const s = lstatSync(d);
      each(d, s.ino, s.mode & 0o7777);
      for (const e of readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) walk(join(d, e.name), each);
    };
    walk(dir, (path, ino, mode) => {
      modes.set(ino, mode);
      chmodSync(path, mode | 0o700);
    });
    act();
    walk(dir, (path, ino) => {
      const mode = modes.get(ino);
      if (mode !== undefined) chmodSync(path, mode);
    });
  }
  function shell(b: Box, cmds: string[]): void {
    asRoot(b.prefix, () => {
      for (const c of cmds) spawnSync('/bin/sh', ['-c', c], { cwd: b.root, env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
    });
  }
  const pasteAll = (b: Box, text: string) => shell(b, commands(b, text));

  type Tree = Record<string, string>;
  /** Every path under `dir`, with its kind, mode, inode and content. The staging folder is left out: the lists lie there. */
  function tree(dir: string): Tree {
    const out: Tree = {};
    const walk = (rel: string) => {
      for (const n of readdirSync(join(dir, rel)).sort()) {
        const r = rel === '' ? n : `${rel}/${n}`;
        if (r === 'private/var/db/wideawake-guard-stage') continue;
        const path = join(dir, r);
        const s = lstatSync(path);
        const kind = s.isDirectory() ? 'folder' : s.isSymbolicLink() ? 'link' : 'file';
        const content = kind === 'file' ? readFileSync(path, 'utf8') : kind === 'link' ? readlinkSync(path) : '';
        out[r] = `${kind} ${(s.mode & 0o7777).toString(8)} ${s.ino} ${content}`;
        if (kind === 'folder') walk(r);
      }
    };
    walk('');
    return out;
  }
  const only = (all: Tree, keep: (path: string) => boolean): Tree => Object.fromEntries(Object.entries(all).filter(([p]) => keep(p)));
  const noScratch = (b: Box) => only(tree(b.prefix), (p) => !/\/recover-(candidate|github-ledger)\.jsonl$/.test(p));
  /** What a paste did, the top of each branch only. */
  function diff(before: Tree, after: Tree) {
    const top = (all: string[]) => all.filter((p) => !all.some((q) => p.startsWith(`${q}/`)));
    return {
      gone: top(Object.keys(before).filter((p) => !(p in after))),
      changed: Object.keys(before).filter((p) => p in after && before[p] !== after[p]),
      added: top(Object.keys(after).filter((p) => !(p in before))),
    };
  }
  const NOTHING = { gone: [], changed: [], added: [] };

  interface Scene { b: Box; list: string; snap: () => Tree; after?: () => void }
  /** Two rows: the whole list, and each of its commands alone. A command that did something spoils the state, so the next one gets a fresh one. */
  function late(name: string, scene: () => Scene): void {
    test(`${name}: the whole list`, () => {
      const s = scene();
      const before = s.snap();
      pasteAll(s.b, s.list);
      expect(diff(before, s.snap())).toEqual(NOTHING);
      s.after?.();
    }, LONG);
    test(`${name}: each command alone`, () => {
      let s = scene();
      const harm: unknown[] = [];
      for (let i = 0, spoiled = false; i < commands(s.b, s.list).length; i++) {
        if (spoiled) s = scene();
        const cmd = commands(s.b, s.list)[i]!;
        const before = s.snap();
        shell(s.b, [cmd]);
        const did = diff(before, s.snap());
        spoiled = JSON.stringify(did) !== JSON.stringify(NOTHING);
        if (spoiled) harm.push({ command: cmd.split(realpathSync(s.b.prefix)).join('').split(`${s.b.root}/`).join(''), ...did });
      }
      expect(harm).toEqual([]);
    }, LONG);
  }

  /** The key and the ledger a dry run does not write. Two lines: the guard has worked. */
  function guardFiles(b: Box, rel = GHOME, ledger = 1): void {
    writeFileSync(at(b, `${rel}/guard-key.pem`), 'the key in use\n');
    writeFileSync(at(b, `${rel}/ledger.jsonl`), '["a made-up line"]\n'.repeat(ledger));
  }
  /** The staged installer as it was, after a change. */
  function restore(b: Box): void {
    copyFileSync(INSTALLER, b.installer);
    const expected = manifestOf(b.stage);
    b.args = b.args.map((a, i) => (b.args[i - 1] === '--expect' ? expected : a));
  }
  const good = (b: Box) => expect(run(b, ANSWERS)).toMatchObject({ code: 0, err: '' });
  /** A run stopped as step 5 begins, and its list. */
  function atStep5(): { b: Box; list: string } {
    const b = box();
    expect(failAt(b, 5).code).toBe(1);
    return { b, list: keptList(b) };
  }
  /** A run stopped in step 10, the plist written; with `files`, the key and the ledger that a real run has by then, too. */
  function atStep10(files = false): { b: Box; list: string } {
    const b = box();
    change(b, 'run $PLUTIL -lint $PFX$PLIST', (files ? `print -r -- 'the key in use' > $PFX$GHOME/guard-key.pem\nprint -r -- '["a made-up line"]' > $PFX$GHOME/ledger.jsonl\n` : '') + STOP);
    expect(run(b, ANSWERS).code).toBe(143);
    const list = keptList(b);
    restore(b);
    return { b, list };
  }
  const clear = (b: Box, ...rels: string[]) => asRoot(b.prefix, () => {
    for (const rel of rels) rmSync(at(b, rel), { recursive: true, force: true });
  });

  late('after a good install of the same project, with the folder of the first run left', () => {
    const { b, list } = atStep5();
    clear(b, GHOME, INBOX.slice(1));
    good(b);
    guardFiles(b);
    return { b, list, snap: () => tree(b.prefix) };
  });

  late('after a good install of the same project, once the list had taken the first run away', () => {
    const { b, list } = atStep5();
    pasteAll(b, list);
    good(b);
    guardFiles(b);
    return { b, list, snap: () => tree(b.prefix) };
  });

  const withLogs = (b: Box): Tree => ({ ...tree(b.prefix), 'launchctl was given': tools(b).log('launchctl'), 'chmod -a was given': tools(b).log('chmod') });
  late('after a run stopped with the plist written, all cleared by hand, and a good install', () => {
    const { b, list } = atStep10();
    clear(b, 'Library/Wideawake', HOME_DIR, 'Library/LaunchDaemons', 'Users/owner/Shared');
    good(b);
    guardFiles(b);
    return { b, list, snap: () => withLogs(b) };
  });

  late('after a good install of another project', () => {
    const { b, list } = atStep5();
    const other = 'beta-shop';
    const repo = join(dirname(dirname(INBOX_ROOT)), 'Projects', other);
    for (const d of ['refs/heads', 'objects/info', 'info']) mkdirSync(at(b, `${repo}/.git/${d}`), { recursive: true });
    for (const f of ['HEAD', 'config', 'refs/heads/main']) writeFileSync(at(b, `${repo}/.git/${f}`), f === 'config' ? '[core]\n\tbare = false\n' : 'x\n');
    const swap: Record<string, string> = { '--project': other, '--repo': repo, '--inbox-root': join(dirname(INBOX_ROOT), 'beta') };
    expect(run(b, ANSWERS, b.args.map((a, i) => swap[b.args[i - 1]!] ?? a))).toMatchObject({ code: 0, err: '' });
    guardFiles(b, `${HOME_DIR}/${other}`);
    const ours = [`Library/Wideawake/${PROJECT}`, GHOME, INBOX_ROOT.slice(1)];
    return {
      b,
      list,
      snap: () => only(tree(b.prefix), (p) => !ours.some((o) => p === o || p.startsWith(`${o}/`))),
      after: () => expect(ours.slice(0, 2).filter((p) => existsSync(at(b, p)))).toEqual([]),
    };
  });

  late('after a recovery made the stopped install a working guard', () => {
    const b = box();
    change(b, 'priv $LAUNCHCTL bootstrap system $PFX$PLIST', "/usr/bin/false || die 'failed: launchctl'", 'instead');
    expect(run(b, ANSWERS).code).toBe(1);
    const list = keptList(b);
    restore(b);
    expect(recover(b)).toMatchObject({ code: 0, err: '' });
    guardFiles(b, GHOME, 2);
    return { b, list, snap: () => withLogs(b) };
  });

  // ---- a recovery ------------------------------------------------------------------------------
  /** An installed guard with an older program than the staged one, and a signing key. */
  function older(): Box {
    const b = box();
    good(b);
    asRoot(b.prefix, () => writeFileSync(at(b, `${PROGRAM}/only-in-the-older.ts`), 'made up\n'));
    writeFileSync(at(b, `${GHOME}/guard-key.pem`), 'the old key\n');
    writeFileSync(at(b, `${GHOME}/ledger.jsonl`), '["a made-up line"]\n');
    return b;
  }
  /** Makes the dry run move the old key and write a new one where openssl would. */
  function realKeys(b: Box, key: string, then = ''): void {
    change(b, '    asguard $MV -n $GHOME/guard-key.pem ', '/bin/mv $PFX$GHOME/guard-key.pem $PFX$KEY_ASIDE');
    change(b, '  asguard $ENV -i PATH=$SAFE_PATH $OPENSSL ecparam', `print -r -- '${key}' > $PFX$GHOME/guard-key.pem\n${then}`);
  }
  /** A recovery stopped in step `n`: in step 5, right after the new key is written; else as the step begins. */
  function stoppedIn(n: number): { b: Box; list: string } {
    const b = older();
    realKeys(b, 'the key of recovery one', n === 5 ? STOP : '');
    const r = recover(b, n === 5 ? [] : [`WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=${n}`]);
    expect(r.code, r.err).toBe(n === 5 ? 143 : 1);
    return { b, list: keptList(b) };
  }
  /** A later recovery, a good one. The kept names hold the second, so it waits for the next. */
  function recoverLater(b: Box): void {
    spawnSync('/bin/sleep', ['1.1']);
    restore(b);
    realKeys(b, 'the key of recovery two');
    expect(recover(b)).toMatchObject({ code: 0, err: '' });
    writeFileSync(at(b, `${GHOME}/ledger.jsonl`), '["a made-up line"]\n'.repeat(2));
  }

  for (const n of [5, 6, 7]) {
    late(`a recovery stopped in step ${n}, after a later good recovery`, () => {
      const { b, list } = stoppedIn(n);
      recoverLater(b);
      return { b, list, snap: () => noScratch(b), after: () => expect(readFileSync(at(b, `${GHOME}/guard-key.pem`), 'utf8')).toBe('the key of recovery two\n') };
    });
  }

  for (const ledger of ['a ledger that names the new key', 'no ledger']) {
    late(`a recovery stopped in step 8 once the guard had recovered, with ${ledger}`, () => {
      const b = older();
      const [old, next] = [testKeyPair(), testKeyPair()];
      const print = fingerprint(next.publicKey);
      realKeys(b, 'the key of recovery one');
      change(b, "    fingerprint='<signing-key fingerprint>'", `    fingerprint=${print}`, 'instead');
      change(b, '  show $SUDO -u $GUARD_USER $ENV -i PATH=$SAFE_PATH HOME=$GHOME $NODE_FS $GUARDDIR/cli.ts recover ', STOP);
      expect(recover(b).code).toBe(143);
      const list = keptList(b);
      const file = at(b, `${GHOME}/ledger.jsonl`);
      rmSync(file);
      if (ledger !== 'no ledger') {
        const first = { seq: 0, prev: GENESIS_PREV, project: PROJECT, kind: 'install' as const, old: '', new: MAIN, ids: [], time: 1 };
        const inForce = fingerprint(old.publicKey);
        appendLine(file, old.privateKey, first);
        appendLine(file, next.privateKey, { ...first, seq: 1, prev: headOf([first]), kind: 'key', old: inForce, new: print, time: 2 }, { inForce });
      }
      return { b, list, snap: () => noScratch(b) };
    });
  }

  late('the program lines of a recovery stopped in step 3, after a later good recovery', () => {
    const { b, list } = stoppedIn3();
    recoverLater(b);
    return { b, list, snap: () => noScratch(b) };
  });

  late('a recovery stopped in step 3, the kept older program then deleted by hand', () => {
    const { b, list } = stoppedIn3();
    const kept = readdirSync(at(b, `Library/Wideawake/${PROJECT}`)).filter((n) => n.startsWith('guard.before-recover-'));
    expect(kept).toHaveLength(1);
    clear(b, `Library/Wideawake/${PROJECT}/${kept[0]}`);
    return { b, list, snap: () => noScratch(b) };
  });
  function stoppedIn3(): { b: Box; list: string } {
    const b = older();
    expect(recover(b, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=3']).code).toBe(1);
    return { b, list: keptList(b) };
  }

  // ---- the accounts -----------------------------------------------------------------------------
  /** A list of accounts made with id 499, pasted; then a later run made them again, and its guard's home. */
  function givenAgain() {
    const d = directory();
    const home = join(makeTmp('guard-install-home'), 'guard-home');
    const m = d.call(`GHOME='${home}' LABEL=local.wideawake.guard.${PROJECT}\nmake_user "$@"\nundo_list`, GUARD_USER, '499', home, 'Wideawake guard');
    expect(m.code, m.err).toBe(0);
    expect(m.undo).toHaveLength(2);
    for (const c of m.undo) expect(c).not.toContain('/usr/bin/dscl');
    d.paste(m.undo);
    expect(d.dump()).toEqual({});
    const again = () => {
      expect(d.make(GUARD_USER, '499').code).toBe(0);
      mkdirSync(home, { recursive: true });
    };
    again();
    return { d, m, again };
  }

  test('accounts given the same id again by a later run: the whole list', () => {
    const { d, m } = givenAgain();
    const before = d.dump();
    d.paste(m.undo);
    expect(d.dump()).toEqual(before);
  });

  test('accounts given the same id again by a later run: each command alone', () => {
    const { m } = givenAgain();
    const harm = m.undo.flatMap((_, i) => {
      const s = givenAgain();
      const before = s.d.dump();
      s.d.paste([s.m.undo[i]!]);
      const gone = Object.keys(before).filter((k) => !(k in s.d.dump()));
      return gone.length === 0 ? [] : [{ command: i, gone }];
    });
    expect(harm).toEqual([]);
  });

  // ---- the sessions' side -------------------------------------------------------------------------
  late('files put into the folders the run made on the sessions\' side', () => {
    const { b, list } = atStep5();
    const files = ['Users/owner/Shared/notes.txt', `${INBOX.slice(1)}/request.json`];
    for (const f of files) writeFileSync(at(b, f), 'made up\n');
    return { b, list, snap: () => only(tree(b.prefix), (p) => files.includes(p)) };
  });

  late('the inbox a good run made anew after the list was followed', () => {
    const { b, list } = atStep5();
    pasteAll(b, list);
    good(b);
    guardFiles(b);
    return { b, list, snap: () => only(tree(b.prefix), (p) => p === INBOX.slice(1)) };
  });

  for (const n of [3, 7]) {
    late(`a stopped install that a recovery then took up, and that stopped too, as step ${n} began`, () => {
      const { b, list } = atStep10(true);
      realKeys(b, 'the key of recovery one');
      expect(recover(b, [`WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=${n}`]).code).toBe(1);
      return { b, list, snap: () => withLogs(b) };
    });
  }

  test('that recovery with only its program put back: its key keeps the list of the install from everything', () => {
    const { b, list } = atStep10(true);
    realKeys(b, 'the key of recovery one');
    const known = undoFiles(b);
    expect(recover(b, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=7']).code).toBe(1);
    const second = undoFiles(b).filter((n) => !known.includes(n));
    expect(second).toHaveLength(1);
    const program = commands(b, readFileSync(join(b.stage, second[0]!), 'utf8')).filter((c) => c.includes('./guard.before-recover-'));
    expect(program).toHaveLength(2);
    const inode = () => lstatSync(at(b, PROGRAM)).ino;
    const recovered = inode();
    shell(b, program);
    expect(inode()).not.toBe(recovered);
    const before = withLogs(b);
    pasteAll(b, list);
    expect(diff(before, withLogs(b))).toEqual(NOTHING);
    expect(readFileSync(at(b, `${GHOME}/guard-key.pem`), 'utf8')).toBe('the key of recovery one\n');
  }, LONG);

  test('that recovery undone by its own list, the list of the install undoes the install', () => {
    const { b, list } = atStep10(true);
    realKeys(b, 'the key of recovery one');
    const known = undoFiles(b);
    expect(recover(b, ['WIDEAWAKE_GUARD_DRYRUN_FAIL_AT=7']).code).toBe(1);
    const second = undoFiles(b).filter((n) => !known.includes(n));
    expect(second).toHaveLength(1);
    pasteAll(b, readFileSync(join(b.stage, second[0]!), 'utf8'));
    expect(readFileSync(at(b, `${GHOME}/guard-key.pem`), 'utf8')).toBe('the key in use\n');
    pasteAll(b, list);
    expect(['Library/Wideawake', HOME_DIR, 'Users/owner/Shared', PLIST_REL].filter((p) => existsSync(at(b, p)))).toEqual([]);
  }, LONG);

  late('a guard that worked, whose ledger was then lost', () => {
    const { b, list } = atStep10(true);
    rmSync(at(b, `${GHOME}/ledger.jsonl`));
    return { b, list, snap: () => withLogs(b) };
  });

  late('a recovery stopped in step 6, after a later good recovery whose key was then lost', () => {
    const { b, list } = stoppedIn(6);
    recoverLater(b);
    rmSync(at(b, `${GHOME}/guard-key.pem`));
    return { b, list, snap: () => noScratch(b) };
  });

  test('a folder of that name made anew, empty, and a new plist in the same place stay', () => {
    const { b, list } = atStep10(true);
    clear(b, 'Library/Wideawake', HOME_DIR);
    for (const d of ['Library/Wideawake', HOME_DIR]) mkdirSync(at(b, d));
    // Another file, not the same one written again.
    writeFileSync(at(b, `${PLIST_REL}.new`), 'a later one\n');
    renameSync(at(b, `${PLIST_REL}.new`), at(b, PLIST_REL));
    pasteAll(b, list);
    expect(['Library/Wideawake', HOME_DIR].map((d) => existsSync(at(b, d)))).toEqual([true, true]);
    expect(readFileSync(at(b, PLIST_REL), 'utf8')).toBe('a later one\n');
  }, LONG);

  test('an account made again with the same id, but another mark of the directory service, stays', () => {
    const d = directory();
    const home = join(makeTmp('guard-install-home'), 'guard-home');
    const marked = (mark: string) => ['Users', 'Groups'].map((kind) => `$DSCL . -create /${kind}/${GUARD_USER} GeneratedUID ${mark}`).join('\n');
    const mark = (n: number) => `0000000${n}-1111-2222-3333-444444444444`;
    const m = d.call(`GHOME='${home}'\nmake_user "$@"\n${marked(mark(1))}\nundo_list`, GUARD_USER, '499', home, 'Wideawake guard');
    expect(m.undo).toHaveLength(2);
    const again = (n: number) => d.call(`make_user "$@"\n${marked(mark(n))}`, GUARD_USER, '499', home, 'Wideawake guard');
    d.paste(m.undo);
    expect(d.dump()).toEqual({});
    expect(again(2).code).toBe(0);
    const before = d.dump();
    expect(d.paste(m.undo).stdout).toContain('or is another account of that name');
    expect(d.dump()).toEqual(before);
  });

  // ---- what cannot be read tells nothing ----------------------------------------------------------
  test.each(['a file that cannot be read', 'a folder', 'a link to nothing'])('a ledger that is %s counts as the ledger of a guard that has worked', (kind) => {
    const { b, list } = atStep5();
    const ledger = at(b, `${GHOME}/ledger.jsonl`);
    if (kind === 'a folder') mkdirSync(ledger);
    else if (kind === 'a link to nothing') symlinkSync(at(b, 'nowhere'), ledger);
    else writeFileSync(ledger, '["a made-up line"]\n', { mode: 0o000 });
    pasteAll(b, list);
    expect([`Library/Wideawake/${PROJECT}/pins`, `${GHOME}/work`, INBOX.slice(1)].filter((p) => !existsSync(at(b, p)))).toEqual([]);
    expect(lstatSync(ledger)).toBeDefined();
    expect(tools(b).log('chmod')).toBe('');
  }, LONG);

  test.skipIf(process.getuid!() === 0)("a home that the one who pastes cannot look into counts as a guard that has worked", () => {
    for (const files of [false, true]) {
      const { b, list } = atStep10(files);
      guardFiles(b, GHOME, 2);
      chmodSync(at(b, GHOME), 0o000);
      // As the sessions' user would paste root's lines: nothing is opened first.
      for (const c of commands(b, list)) spawnSync('/bin/sh', ['-c', c], { cwd: b.root, env: { PATH: '/usr/bin:/bin' } });
      chmodSync(at(b, GHOME), 0o700);
      expect([tools(b).log('chmod'), tools(b).log('launchctl')]).toEqual(['', '']);
      expect([`Library/Wideawake/${PROJECT}/pins`, `${GHOME}/guard-key.pem`, PLIST_REL, INBOX.slice(1)].filter((p) => !existsSync(at(b, p)))).toEqual([]);
    }
  }, LONG);

  test("a link to nothing in the place of the guard's home is not a home that is gone", () => {
    const { b, list } = atStep5();
    clear(b, GHOME);
    symlinkSync(at(b, 'nowhere'), at(b, GHOME));
    pasteAll(b, list);
    expect(existsSync(at(b, `Library/Wideawake/${PROJECT}/pins`))).toBe(true);
    expect(existsSync(at(b, INBOX.slice(1)))).toBe(true);
    expect(lstatSync(at(b, GHOME)).isSymbolicLink()).toBe(true);
  }, LONG);

  test('a recovery stopped in step 7, with a ledger that cannot be read: the key and the program stay', () => {
    const { b, list } = stoppedIn(7);
    chmodSync(at(b, `${GHOME}/ledger.jsonl`), 0o000);
    pasteAll(b, list);
    expect(readFileSync(at(b, `${GHOME}/guard-key.pem`), 'utf8')).toBe('the key of recovery one\n');
    expect(readdirSync(at(b, PROGRAM))).not.toContain('only-in-the-older.ts');
  }, LONG);

  // ---- the other side: pasted at once, a list still undoes what its run did -----------------------
  test.each([['step 5', atStep5], ['step 10, the plist written', atStep10], ['step 10, with the key and the ledger', () => atStep10(true)]] as const)('pasted at once, twice too, the list of a run stopped at %s leaves nothing of it', (at_, stop) => {
    const { b, list } = stop();
    const t = tools(b);
    // A dry run makes no account: they are put there with the ids the list names.
    for (const [, kind, name, key, id] of list.matchAll(/-read '?\/(Users|Groups)\/([a-z0-9_-]+)'? (\w+) [^\n]*?= '\w+: (\d+)'/g)) t.d.put(kind as 'Users' | 'Groups', name!, { [key!]: id! });
    expect(Object.keys(t.d.dump()).sort()).toEqual([`Groups/${CHECK_USER}`, `Groups/${GUARD_USER}`, `Users/${CHECK_USER}`, `Users/${GUARD_USER}`].sort());
    for (const time of ['once', 'twice']) {
      pasteAll(b, list);
      expect(['Library/Wideawake', HOME_DIR, 'Users/owner/Shared', PLIST_REL].filter((p) => existsSync(at(b, p))), time).toEqual([]);
      expect(t.d.dump(), time).toEqual({});
    }
    expect(t.log('chmod')).toContain(`-a user:${GUARD_USER} allow`);
    if (at_ !== 'step 5') expect(t.log('launchctl')).toContain('bootout system/');
  }, LONG);

  test.each([5, 6, 7])('pasted at once, twice too, the list of a recovery stopped in step %i gives the old key and the older program back', (n) => {
    const { b, list } = stoppedIn(n);
    const kept = readdirSync(at(b, `Library/Wideawake/${PROJECT}`)).filter((f) => f.startsWith('guard.before-recover-'));
    expect(kept).toHaveLength(1);
    const program = (dir: string) => Object.fromEntries(readdirSync(at(b, dir)).sort().map((f) => [f, readFileSync(at(b, `${dir}/${f}`), 'utf8')]));
    const before = program(`Library/Wideawake/${PROJECT}/${kept[0]}`);
    expect(Object.keys(before)).toContain('only-in-the-older.ts');
    for (const time of ['once', 'twice']) {
      pasteAll(b, list);
      expect(readFileSync(at(b, `${GHOME}/guard-key.pem`), 'utf8'), time).toBe('the old key\n');
      expect(program(PROGRAM), time).toEqual(before);
      expect(readdirSync(at(b, `Library/Wideawake/${PROJECT}`)).filter((f) => f.startsWith('guard')), time).toEqual(['guard']);
    }
  }, LONG);
});
