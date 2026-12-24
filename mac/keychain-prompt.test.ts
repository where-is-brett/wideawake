import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = join(import.meta.dirname, 'keychain-prompt');
const KEY = 'a'.repeat(64);
const KEY_ID = `${'b'.repeat(32)}.access`;
const SECURITY_LINE = 'readonly SECURITY=/usr/bin/security';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

interface Setup { dir: string; home: string; logs: string; copy: string; bin: string; keychain: string }

function setup(): Setup {
  const dir = mkdtempSync(join(tmpdir(), 'kc-'));
  roots.push(dir);
  const home = join(dir, 'home');
  const logs = join(dir, 'logs');
  const bin = join(dir, 'fakes');
  mkdirSync(join(home, 'Library', 'Keychains'), { recursive: true });
  mkdirSync(logs);
  mkdirSync(bin);
  const keychain = join(home, 'Library', 'Keychains', 'login.keychain-db');
  writeFileSync(keychain, '');
  writeFileSync(join(bin, 'security'), `#!/bin/sh
printf '%s\\n' "$*" >> '${logs}/argv.log'
env >> '${logs}/env.log'
case "$1" in
  -i) cat >> '${logs}/stdin.log'; printf '%s\\n' '---' >> '${logs}/stdin.log'; [ ! -f '${logs}/addfail' ] || exit 50 ;;
  find-generic-password) [ ! -f '${logs}/missing' ] || exit 44 ;;
  delete-generic-password) [ ! -f '${logs}/delfail' ] || exit 45 ;;
esac
exit 0
`);
  chmodSync(join(bin, 'security'), 0o755);
  // A copy whose program-table line names the fake by bare name and whose path is the test PATH.
  const lines = readFileSync(script, 'utf8').split('\n');
  const at = lines.flatMap((l, i) => (l === SECURITY_LINE ? [i] : []));
  if (at.length !== 1) throw new Error(`expected one program-table line, found ${at.length}`);
  lines[at[0]!] = 'readonly SECURITY=security';
  const p = lines.flatMap((l, i) => (l === 'path=()' ? [i] : []));
  if (p.length !== 1) throw new Error('expected one path=() line');
  lines[p[0]!] = 'path=(${(s.:.)PATH})';
  const copy = join(dir, 'keychain-prompt');
  writeFileSync(copy, lines.join('\n'));
  chmodSync(copy, 0o755);
  return { dir, home, logs, copy, bin, keychain };
}

function run(s: Setup, input: string, env: Record<string, string> = {}) {
  const extra = Object.entries(env).map(([k, v]) => `${k}=${v}`);
  const r = spawnSync('/usr/bin/env', ['-i', `PATH=${s.bin}:/usr/bin:/bin`, `HOME=${s.home}`, ...extra, '/bin/zsh', '-f', s.copy], {
    cwd: s.dir, input, encoding: 'utf8', timeout: 30_000,
  });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}

const read = (s: Setup, name: string) => (existsSync(join(s.logs, name)) ? readFileSync(join(s.logs, name), 'utf8') : '');

describe('keychain prompt', () => {
  it('stores both items, with the values only on security\'s standard input', () => {
    const s = setup();
    const r = run(s, `${KEY_ID}\n${KEY}\n`);
    expect(r.code).toBe(0);
    const argv = read(s, 'argv.log');
    expect(argv).not.toContain(KEY);
    expect(argv).not.toContain(KEY_ID);
    expect(argv.split('\n').filter((l) => l.startsWith('-i'))).toEqual(['-i', '-i']);
    const stdin = read(s, 'stdin.log');
    expect(stdin).toContain(KEY);
    expect(stdin).toContain(KEY_ID);
    expect(stdin).toMatch(/add-generic-password[^\n]*-s wideawake-mac-id[^\n]*-a mac[^\n]*-w b{32}\.access[^\n]*-T \/usr\/bin\/security[^\n]*-U/);
    expect(stdin).toMatch(/add-generic-password[^\n]*-s wideawake-mac-secret[^\n]*-a mac[^\n]*-w a{64}[^\n]*-T \/usr\/bin\/security[^\n]*-U/);
    expect(stdin).toContain(s.keychain);
    expect(argv).toMatch(/find-generic-password -s wideawake-mac-id -a mac/);
    expect(argv).toMatch(/find-generic-password -s wideawake-mac-secret -a mac/);
    expect(argv).not.toMatch(/find-generic-password[^\n]* -w/);
    expect(r.out).toMatch(/stored/);
    expect(r.out).not.toMatch(/not stored/);
    expect(r.out + r.err).not.toContain(KEY);
    expect(r.out + r.err).not.toContain(KEY_ID);
  });

  it('says it asks for exactly two values before it asks, then prompts exactly twice', () => {
    const s = setup();
    const r = run(s, `${KEY_ID}\n${KEY}\nextra line\n`);
    expect(r.code).toBe(0);
    const intro = r.out.indexOf('exactly two values');
    const first = r.out.indexOf('Key id:');
    const second = r.out.indexOf('Key secret:');
    expect(intro).toBeGreaterThanOrEqual(0);
    expect(first).toBeGreaterThan(intro);
    expect(second).toBeGreaterThan(first);
    expect(r.out.slice(0, first)).toMatch(/stop and type nothing/);
    expect(r.out.match(/Key id:/g)).toHaveLength(1);
    expect(r.out.match(/Key secret:/g)).toHaveLength(1);
    expect(r.out.match(/^[A-Za-z ]+: ?$/gm) ?? []).toHaveLength(0);
    expect(r.out).not.toContain('extra line');
  });

  it('refuses a secret of 63 characters before security runs', () => {
    const s = setup();
    const r = run(s, `${KEY_ID}\n${'a'.repeat(63)}\n`);
    expect(r.code).toBe(1);
    expect(existsSync(join(s.logs, 'argv.log'))).toBe(false);
    expect(r.out + r.err).not.toContain('a'.repeat(63));
    expect(r.out + r.err).toMatch(/not stored/);
  });

  it.each([
    ['an id of the wrong shape', 'b'.repeat(32), KEY],
    ['an id with upper case', `${'B'.repeat(32)}.access`, KEY],
    ['a secret with a non-hex character', KEY_ID, `${'a'.repeat(63)}g`],
    ['a secret of 65 characters', KEY_ID, 'a'.repeat(65)],
    ['an empty secret', KEY_ID, ''],
  ])('refuses %s', (_n, id, secret) => {
    const s = setup();
    const r = run(s, `${id}\n${secret}\n`);
    expect(r.code).toBe(1);
    expect(existsSync(join(s.logs, 'argv.log'))).toBe(false);
    expect(r.out + r.err).not.toContain(secret || '\u0000');
  });

  it('refuses a keychain that is not a plain file', () => {
    const s = setup();
    rmSync(s.keychain);
    writeFileSync(join(s.dir, 'elsewhere'), '');
    symlinkSync(join(s.dir, 'elsewhere'), s.keychain);
    const r = run(s, `${KEY_ID}\n${KEY}\n`);
    expect(r.code).toBe(1);
    expect(existsSync(join(s.logs, 'argv.log'))).toBe(false);
    rmSync(s.keychain);
    const r2 = run(s, `${KEY_ID}\n${KEY}\n`);
    expect(r2.code).toBe(1);
    expect(existsSync(join(s.logs, 'argv.log'))).toBe(false);
  });

  it('prints not stored, and exits non-zero, when an item cannot be found afterwards', () => {
    const s = setup();
    writeFileSync(join(s.logs, 'missing'), '');
    const r = run(s, `${KEY_ID}\n${KEY}\n`);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/not stored/);
    expect(r.out + r.err).not.toContain(KEY);
  });

  it('reads nothing more: an extra line changes nothing', () => {
    const a = setup();
    const b = setup();
    const ra = run(a, `${KEY_ID}\n${KEY}\n`);
    const rb = run(b, `${KEY_ID}\n${KEY}\nextra line\n`);
    expect(rb.out).toBe(ra.out);
    expect(rb.code).toBe(ra.code);
    expect(ra.code).toBe(0);
    expect(rb.code).toBe(0);
    expect(read(b, 'stdin.log').split(b.dir).join('X')).toBe(read(a, 'stdin.log').split(a.dir).join('X'));
  });

  it('keeps the values out of every child\'s environment, even when the caller exports the same names', () => {
    const s = setup();
    const r = run(s, `${KEY_ID}\n${KEY}\n`, { id: 'planted-id', secret: 'planted-secret', MATCH: 'planted-match' });
    expect(r.code).toBe(0);
    const env = read(s, 'env.log');
    expect(env.length).toBeGreaterThan(0);
    expect(env).not.toContain(KEY);
    expect(env).not.toContain(KEY_ID);
    expect(env).not.toMatch(/^(id|secret|MATCH|match)=/m);
  });

  it('prints not stored and exits 1 when security -i fails, even though an older item exists', () => {
    const s = setup();
    writeFileSync(join(s.logs, 'addfail'), '');
    const r = run(s, `${KEY_ID}\n${KEY}\n`);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/not stored/);
    expect(r.out).not.toMatch(/: stored/);
    expect(r.out + r.err).not.toContain(KEY);
  });

  it('deletes an existing item before it adds, and stores nothing if the delete fails', () => {
    const s = setup();
    const r = run(s, `${KEY_ID}\n${KEY}\n`);
    expect(r.code).toBe(0);
    const lines = read(s, 'argv.log').split('\n');
    const del = lines.findIndex((l) => l.startsWith('delete-generic-password -s wideawake-mac-id -a mac'));
    const add = lines.findIndex((l) => l === '-i');
    expect(del).toBeGreaterThanOrEqual(0);
    expect(del).toBeLessThan(add);
    const f = setup();
    writeFileSync(join(f.logs, 'delfail'), '');
    const rf = run(f, `${KEY_ID}\n${KEY}\n`);
    expect(rf.code).toBe(1);
    expect(rf.out).toMatch(/not stored/);
    expect(read(f, 'stdin.log')).toBe('');
  });

  it('tells him to type each value at its own prompt', () => {
    const s = setup();
    const r = run(s, `${KEY_ID}\n${KEY}\n`);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/own prompt/);
  });

  it.each(['Library', 'Library/Keychains'])('refuses a link at %s', (where) => {
    const s = setup();
    const real = join(s.dir, 'real');
    mkdirSync(join(real, 'Keychains'), { recursive: true });
    writeFileSync(join(real, 'Keychains', 'login.keychain-db'), '');
    mkdirSync(join(real, 'Keychains'), { recursive: true });
    if (where === 'Library') {
      rmSync(join(s.home, 'Library'), { recursive: true });
      symlinkSync(real, join(s.home, 'Library'));
    } else {
      rmSync(join(s.home, 'Library', 'Keychains'), { recursive: true });
      symlinkSync(join(real, 'Keychains'), join(s.home, 'Library', 'Keychains'));
    }
    const r = run(s, `${KEY_ID}\n${KEY}\n`);
    expect(r.code).toBe(1);
    expect(existsSync(join(s.logs, 'argv.log'))).toBe(false);
  });

  it('writes no temporary file: a folder set as TMPPREFIX and TMPDIR stays empty', () => {
    const s = setup();
    const tmp = join(s.dir, 'tmp');
    mkdirSync(tmp);
    const r = run(s, `${KEY_ID}\n${KEY}\n`, { TMPPREFIX: join(tmp, 'zsh'), TMPDIR: tmp });
    expect(r.code).toBe(0);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('holds no here-document and no here-string', () => {
    expect(readFileSync(script, 'utf8')).not.toContain('<<');
  });
});

// Cloudflare's new secret form, built at run time from parts so no source line holds a whole one.
const NEW_FORM = 'cfast_' + 'A'.repeat(20) + 'z9'.repeat(10) + '0123abcd';

describe('the key shape', () => {
  it('stores a secret of Cloudflare\'s new form', () => {
    const s = setup();
    const r = run(s, `${KEY_ID}\n${NEW_FORM}\n`);
    expect(r.code).toBe(0);
    expect(read(s, 'stdin.log')).toContain(`-w ${NEW_FORM}`);
    expect(read(s, 'argv.log').split('\n').filter((l) => l.startsWith('-i'))).toEqual(['-i', '-i']);
    expect(read(s, 'argv.log')).not.toContain(NEW_FORM);
    expect(r.out).not.toMatch(/not stored/);
    expect(r.out + r.err).not.toContain(NEW_FORM);
  });

  const head = 'cfast_' + 'A'.repeat(20);
  const mid = 'z9'.repeat(10);
  it.each([
    ['the new form with a NUL then x', NEW_FORM + '\u0000x'],
    ['the new form with a NUL in place of a character', head + '\u0000' + mid.slice(1) + '0123abcd'],
    ['the new form with a space', head + ' ' + mid.slice(1) + '0123abcd'],
    ['the new form with a tab', head + '\t' + mid.slice(1) + '0123abcd'],
    ['the new form with a trailing carriage return', NEW_FORM + '\r'],
    ['the new form with a quote', head + '"' + mid.slice(1) + '0123abcd'],
    ['the new form with a single quote', head + "'" + mid.slice(1) + '0123abcd'],
    ['the new form with a backslash', head + '\\' + mid.slice(1) + '0123abcd'],
    ['the new form with a dollar sign', head + '$' + mid.slice(1) + '0123abcd'],
    ['the new form with a newline inside', head + '\n' + mid + '0123abcd'],
    ['the new form with an accented letter in the 40', head + 'é' + mid.slice(2) + '0123abcd'],
    ['the new form with a full-width letter in the 40', head + 'Ａ' + mid.slice(3) + '0123abcd'],
    ['the new form with a capital in the checksum', 'cfast_' + 'A'.repeat(20) + mid + '0123abcD'],
    ['the new form with 39 characters', 'cfast_' + 'A'.repeat(19) + mid + '0123abcd'],
    ['the new form with 41 characters', 'cfast_' + 'A'.repeat(21) + mid + '0123abcd'],
    ['the new form with a checksum of 7', 'cfast_' + 'A'.repeat(20) + mid + '0123abc'],
    ['the new form with a checksum of 9', 'cfast_' + 'A'.repeat(20) + mid + '0123abcde'],
    ['the new form with CFAST_', 'CFAST_' + 'A'.repeat(20) + mid + '0123abcd'],
    ['the new form with cfast-', 'cfast-' + 'A'.repeat(20) + mid + '0123abcd'],
    ['the legacy form with a NUL then x', KEY + '\u0000x'],
    ['the legacy form with a NUL in place of a character', 'a'.repeat(63) + '\u0000'],
    ['the legacy form with a trailing carriage return', KEY + '\r'],
    ['the legacy form with a newline inside', 'a'.repeat(30) + '\n' + 'a'.repeat(34)],
  ])('refuses %s', (_n, secret) => {
    const s = setup();
    const r = run(s, `${KEY_ID}\n${secret}\n`);
    expect(r.code).toBe(1);
    expect(r.out).toContain('not stored: a value is not the right shape');
    expect(existsSync(join(s.logs, 'argv.log'))).toBe(false);
    expect(existsSync(join(s.logs, 'stdin.log'))).toBe(false);
  });

  it.each([
    ['an id with a NUL then x', `${KEY_ID}\u0000x`],
    ['an id with a NUL in place of a character', `${'b'.repeat(31)}\u0000.access`],
    ['an id with a NUL before the end', `${'b'.repeat(32)}.acces\u0000`],
  ])('refuses %s', (_n, id) => {
    const s = setup();
    const r = run(s, `${id}\n${KEY}\n`);
    expect(r.code).toBe(1);
    expect(r.out).toContain('not stored: a value is not the right shape');
    expect(existsSync(join(s.logs, 'argv.log'))).toBe(false);
  });
});

// ---- a project of the machine list: --project <id> --list <path> ----

const ID_ITEM = 'wideawake-mac-id.shop';
const SECRET_ITEM = 'wideawake-mac-secret.shop';
const PLAIN = ['wideawake-mac-id', 'wideawake-mac-secret'] as const;
const OLD_ID = `${'c'.repeat(32)}.access`;
const OLD_KEY = 'd'.repeat(64);
const SITE = 'dash.shop.example';
const listOf = (...lines: string[]) => `${['format=1', 'user=owner', ...lines].join('\n')}\n`;
const LIST = listOf('project.shop.repo=/srv/shop', `project.shop.site=${SITE}`);

const USAGE = 'not stored: call it as keychain-prompt, or as keychain-prompt --project <id> --list <absolute path of the machine list>\n';
const BAD_ID = 'not stored: the project id is not in the form of the list\n';
const REFUSED = 'not stored: the machine list is refused\n';
const NOT_LISTED = 'not stored: the project is not in the list once, with one repo line and one site line\n';
const BAD_SITE = 'not stored: the site in the list is not in the form of a host name\n';
const NONE_KEPT = 'not stored: the keychain shows no key for the project shop now. Run this command again.';
const LEFT = 'not stored: part of a key for shop may still be in the keychain. Run this command again.';
const REPLACES = 'This replaces the key stored for shop.';

interface Project extends Setup { list: string }

// Changes the copy at one line that must be there exactly once.
function edit(copy: string, find: (l: string) => boolean, to: (l: string) => string): void {
  const lines = readFileSync(copy, 'utf8').split('\n');
  const at = lines.flatMap((l, i) => (find(l) ? [i] : []));
  if (at.length !== 1) throw new Error(`expected one such line, found ${at.length}`);
  lines[at[0]!] = to(lines[at[0]!]!);
  writeFileSync(copy, lines.join('\n'));
}

// The made-up security here keeps a made-up keychain, one file an item, so that what stands after a run can be read.
// The copy's path stays empty, so a run that started any program but this one would fail.
function project(list: string | null = LIST): Project {
  const s = setup();
  const l = s.logs;
  mkdirSync(join(l, 'items'));
  writeFileSync(join(s.bin, 'security'), `#!/bin/sh
PATH=/usr/bin:/bin
L='${l}'
printf '%s\\n' "$*" >> "$L/argv.log"
env >> "$L/env.log"
echo made-up-noise; echo made-up-noise >&2
case "$1" in
  -i) line=$(cat); printf '%s\\n' "$line" >> "$L/stdin.log"; set -- $line; verb=add; svc=$3; val=$7 ;;
  find-generic-password) verb=find; svc=$3 ;;
  delete-generic-password) verb=delete; svc=$3 ;;
  *) exit 99 ;;
esac
printf '%s %s\\n' "$verb" "$svc" >> "$L/calls.log"
n=$(grep -cxF -e "$verb $svc" "$L/calls.log")
if [ -f "$L/signal" ]; then
  read -r sv ss sig < "$L/signal"
  if [ "$verb $svc" = "$sv $ss" ]; then kill -$sig $PPID; kill -$sig $$; sleep 0.2; fi
fi
if [ -f "$L/fail" ] && grep -qxF -e "$verb $svc $n" -e "$verb $svc *" "$L/fail"; then exit 1; fi
# From the call of this number on, every call says there is no such item and does nothing.
if [ -f "$L/gone" ] && [ "$(grep -c . "$L/calls.log")" -ge "$(cat "$L/gone")" ]; then exit 44; fi
# "<verb> <service> <status>": that call does nothing and ends with that status.
if [ -f "$L/idle" ]; then
  status=$(sed -n "s/^$verb $svc //p" "$L/idle")
  if [ -n "$status" ]; then exit "$status"; fi
fi
case "$verb" in
  find) [ -f "$L/items/$svc" ] || exit 44 ;;
  delete) [ -f "$L/items/$svc" ] || exit 44; rm "$L/items/$svc" ;;
  add) printf '%s' "$val" > "$L/items/$svc" ;;
esac
if [ -f "$L/after" ] && grep -qxF -e "$verb $svc" "$L/after"; then exit 1; fi
exit 0
`);
  edit(s.copy, (x) => x === 'readonly SECURITY=security', () => `readonly SECURITY='${join(s.bin, 'security')}'`);
  edit(s.copy, (x) => x === 'path=(${(s.:.)PATH})', () => 'path=()');
  const at = join(s.dir, 'machine');
  if (list !== null) {
    writeFileSync(at, list);
    chmodSync(at, 0o644);
  }
  return { ...s, list: at };
}

const args = (s: Project, id = 'shop') => ['--project', id, '--list', s.list];
const item = (s: Project, name: string) => (existsSync(join(s.logs, 'items', name)) ? readFileSync(join(s.logs, 'items', name), 'utf8') : null);
const kept = (s: Project) => [item(s, ID_ITEM), item(s, SECRET_ITEM)];
const seed = (s: Project, name: string, value: string) => writeFileSync(join(s.logs, 'items', name), value);
const seedPair = (s: Project) => {
  seed(s, ID_ITEM, OLD_ID);
  seed(s, SECRET_ITEM, OLD_KEY);
};
const last = (out: string) => out.trimEnd().split('\n').at(-1);

// Every file under a folder, without what the made-up security was given and keeps.
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const at = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'items' ? [] : files(at);
    return e.isFile() && e.name !== 'stdin.log' ? [at] : [];
  });
}

// One run, and in every one of them neither value is in an argument, in an environment, on the screen or in a file.
function runArgs(s: Project, argv: string[], input = `${KEY_ID}\n${KEY}\n`, env: Record<string, string> = {}) {
  const extra = Object.entries(env).map(([k, v]) => `${k}=${v}`);
  const r = spawnSync('/usr/bin/env', ['-i', `HOME=${s.home}`, `TMPDIR=${s.dir}`, `TMPPREFIX=${join(s.dir, 'zsh')}`, ...extra, '/bin/zsh', '-f', s.copy, ...argv], {
    cwd: s.dir, input, encoding: 'utf8', timeout: 30_000,
  });
  const seen = [r.stdout, r.stderr, ...files(s.dir).map((f) => readFileSync(f, 'utf8'))].join('\n');
  for (const value of [KEY, KEY_ID, OLD_KEY, OLD_ID]) expect(seen).not.toContain(value);
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}

// Nothing asked and nothing stored: one line, and security not started.
function refusedWith(s: Project, r: { code: number; out: string; err: string }, line: string): void {
  expect(r).toEqual({ code: 1, out: line, err: '' });
  expect(existsSync(join(s.logs, 'argv.log'))).toBe(false);
}

describe('a project of the list', () => {
  it('stores both items under the names with the id, and says whose page before it asks', () => {
    const s = project();
    const r = runArgs(s, args(s));
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(kept(s)).toEqual([KEY_ID, KEY]);
    const where = r.out.indexOf(`For the project shop, whose page is ${SITE}.\n`);
    expect(where).toBeGreaterThanOrEqual(0);
    expect(where).toBeLessThan(r.out.indexOf('Key id:'));
    expect(r.out).not.toContain('replaces');
    expect(r.out.match(/Key id:/g)).toHaveLength(1);
    expect(r.out.match(/Key secret:/g)).toHaveLength(1);
    expect(r.out).toContain('id item: stored\nsecret item: stored\n');
    const stdin = read(s, 'stdin.log').split('\n').filter(Boolean);
    expect(stdin).toEqual([
      `add-generic-password -s ${ID_ITEM} -a mac -w ${KEY_ID} -T /usr/bin/security -U "${s.keychain}"`,
      `add-generic-password -s ${SECRET_ITEM} -a mac -w ${KEY} -T /usr/bin/security -U "${s.keychain}"`,
    ]);
    expect(read(s, 'argv.log')).not.toMatch(/find-generic-password[^\n]* -w/);
    for (const l of read(s, 'argv.log').split('\n').filter((x) => x !== '' && x !== '-i')) expect(l).toContain(`-a mac ${s.keychain}`);
  });

  it.each([
    ['both items', [ID_ITEM, SECRET_ITEM]],
    ['the id item alone', [ID_ITEM]],
    ['the secret item alone', [SECRET_ITEM]],
  ])('says that it replaces, before it asks, where %s is there', (_n, there) => {
    const s = project();
    for (const name of there) seed(s, name, name === ID_ITEM ? OLD_ID : OLD_KEY);
    const r = runArgs(s, args(s));
    expect(r.code).toBe(0);
    expect(r.out.indexOf(REPLACES)).toBeGreaterThanOrEqual(0);
    expect(r.out.indexOf(REPLACES)).toBeLessThan(r.out.indexOf('Key id:'));
    expect(kept(s)).toEqual([KEY_ID, KEY]);
  });

  it('takes both old items away, then stores both, then looks both up', () => {
    const s = project();
    seedPair(s);
    expect(runArgs(s, args(s)).code).toBe(0);
    expect(read(s, 'calls.log').split('\n').filter(Boolean)).toEqual([
      `find ${ID_ITEM}`, `find ${SECRET_ITEM}`,
      `delete ${ID_ITEM}`, `delete ${SECRET_ITEM}`,
      `find ${ID_ITEM}`, `find ${SECRET_ITEM}`,
      `add ${ID_ITEM}`, `add ${SECRET_ITEM}`,
      `find ${ID_ITEM}`, `find ${SECRET_ITEM}`,
    ]);
  });

  it('never touches the pair without an id', () => {
    const s = project();
    for (const name of PLAIN) seed(s, name, 'plain');
    expect(runArgs(s, args(s)).code).toBe(0);
    expect(PLAIN.map((n) => item(s, n))).toEqual(['plain', 'plain']);
    expect(read(s, 'calls.log')).not.toMatch(/wideawake-mac-(id|secret)\n/);
    expect(runArgs(s, args(s)).out).toContain(REPLACES);
  });

  it('a run without arguments never touches a pair with an id, and reads no list', () => {
    const s = project(null);
    seedPair(s);
    const r = runArgs(s, []);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain('For the project');
    expect(kept(s)).toEqual([OLD_ID, OLD_KEY]);
    expect(PLAIN.map((n) => item(s, n))).toEqual([KEY_ID, KEY]);
    expect(read(s, 'calls.log')).not.toContain('.shop');
  });

  it.each<[string, (list: string) => string[]]>([
    ['the list missing', () => ['--project', 'shop']],
    ['the project missing', (l) => ['--list', l]],
    ['an id missing', (l) => ['--project', '--list', l]],
    ['a path missing', () => ['--project', 'shop', '--list']],
    ['the order turned round', (l) => ['--list', l, '--project', 'shop']],
    ['the project twice', () => ['--project', 'shop', '--project', 'shop']],
    ['the list twice', (l) => ['--list', l, '--list', l]],
    ['all of it twice', (l) => ['--project', 'shop', '--list', l, '--project', 'shop', '--list', l]],
    ['another first word', (l) => ['--projects', 'shop', '--list', l]],
    ['another third word', (l) => ['--project', 'shop', '--lists', l]],
    ['an empty argument', () => ['']],
    ['an empty id', (l) => ['--project', '', '--list', l]],
    ['an empty path', () => ['--project', 'shop', '--list', '']],
    ['a relative path', () => ['--project', 'shop', '--list', 'machine']],
    ['the id joined to its word', (l) => ['--project=shop', '--list', l]],
    ['a third argument', (l) => ['--project', 'shop', '--list', l, 'extra-word']],
    ['an empty fifth argument', (l) => ['--project', 'shop', '--list', l, '']],
    ['a value as an argument', () => [KEY_ID]],
    ['two values as arguments', () => [KEY_ID, KEY]],
    ['a value after the four', (l) => ['--project', 'shop', '--list', l, KEY]],
  ])('refuses %s, saying only how it is called', (_n, of) => {
    const s = project();
    refusedWith(s, runArgs(s, of(s.list)), USAGE);
  });

  it.each([
    ['upper case', 'Shop'], ['21 characters', 'a'.repeat(21)], ['an underscore', 'sh_op'], ['a dot', 'sh.op'],
    ['a space', 'sh op'], ['a newline', 'shop\n'], ['a star', '*'], ['an accented letter', 'shöp'], ['a value in its place', KEY],
  ])('refuses an id with %s, without repeating it', (_n, id) => {
    // Even where the list holds lines under such a name; a value is not written into one.
    const s = project(id === KEY ? LIST : listOf(`project.${id}.repo=/srv/shop`, `project.${id}.site=${SITE}`));
    refusedWith(s, runArgs(s, args(s, id)), BAD_ID);
  });

  it('takes an id of 20 characters with digits and a dash', () => {
    const id = 'shop-2345678901234567';
    const twenty = id.slice(0, 20);
    const s = project(listOf(`project.${twenty}.repo=/srv/shop`, `project.${twenty}.site=${SITE}`));
    expect(runArgs(s, args(s, twenty)).code).toBe(0);
    expect(item(s, `wideawake-mac-id.${twenty}`)).toBe(KEY_ID);
  });

  const repo = 'project.shop.repo=/srv/shop';
  const site = `project.shop.site=${SITE}`;
  it.each([
    ['not there', listOf('project.other.repo=/srv/other', 'project.other.site=dash.other.example')],
    ['there twice', listOf(repo, site, repo, site)],
    ['without a site', listOf(repo)],
    ['without a repo line', listOf(site)],
    ['with two sites', listOf(repo, site, 'project.shop.site=dash.other.example')],
    ['with two repo lines', listOf(repo, repo, site)],
    ['only in comments', listOf(`#${repo}`, `#${site}`)],
  ])('refuses a project that is %s', (_n, list) => {
    const s = project(list);
    refusedWith(s, runArgs(s, args(s)), NOT_LISTED);
  });

  it('judges nothing else of the list, takes CRLF and a last line with no end', () => {
    const s = project(`not a line\nformat=9\n${repo}\r\nproject.other.site=BAD\r\n${site} \r`);
    const r = runArgs(s, args(s));
    expect(r.code).toBe(0);
    expect(r.out).toContain(`whose page is ${SITE}.\n`);
  });

  const long = (n: number) => `${'a.'.repeat(120)}${'b'.repeat(n - 240)}`;
  it('takes a site of 253 characters', () => {
    const s = project(listOf(repo, `project.shop.site=${long(253)}`));
    expect(runArgs(s, args(s)).code).toBe(0);
  });

  it.each([
    ['a control character', 'dash.shop\u0001.example'],
    ['an escape sequence', '\u001b[2Jdash.shop.example'],
    ['a NUL', 'dash.shop.example\u0000x'],
    ['a space', 'dash.shop .example'],
    ['254 characters', long(254)],
    ['no dot', 'localhost'],
    ['upper case', 'Dash.shop.example'],
    ['a dot at the end', 'dash.shop.example.'],
    ['a dash at the end of a part', 'dash-.shop.example'],
    ['a dash at the start of a part', 'dash.-shop.example'],
    ['a scheme', 'https://dash.shop.example'],
    ['an accented letter', 'dash.shöp.example'],
    ['nothing', ''],
  ])('refuses a site with %s, before anything goes to the screen', (_n, value) => {
    const s = project(listOf(repo, `project.shop.site=${value}`));
    refusedWith(s, runArgs(s, args(s)), BAD_SITE);
  });

  it('refuses a list that is gone', () => {
    const s = project(null);
    refusedWith(s, runArgs(s, args(s)), REFUSED);
  });

  it.each<[string, (s: Project) => void]>([
    ['a link', (s) => {
      writeFileSync(join(s.dir, 'real'), LIST);
      rmSync(s.list);
      symlinkSync(join(s.dir, 'real'), s.list);
    }],
    ['a pipe', (s) => {
      rmSync(s.list);
      if (spawnSync('/usr/bin/mkfifo', [s.list]).status !== 0) throw new Error('mkfifo');
    }],
    ['a folder', (s) => {
      rmSync(s.list);
      mkdirSync(s.list);
    }],
    ['of 65537 bytes', (s) => writeFileSync(s.list, LIST + '#'.repeat(65537 - LIST.length))],
    ['writable by the group', (s) => chmodSync(s.list, 0o664)],
    ['writable by others', (s) => chmodSync(s.list, 0o646)],
  ])('refuses a list that is %s', (_n, make) => {
    const s = project();
    make(s);
    refusedWith(s, runArgs(s, args(s)), REFUSED);
  });

  it('takes a list of 65536 bytes', () => {
    const s = project(LIST + '#'.repeat(65536 - LIST.length));
    expect(runArgs(s, args(s)).code).toBe(0);
  });

  it('refuses a list that is neither root\'s nor the user\'s, and takes one of root\'s', () => {
    const s = project();
    edit(s.copy, (x) => x === 'readonly ME=$UID', () => 'readonly ME=99999');
    refusedWith(s, runArgs(s, args(s)), REFUSED);
    // A plain file of root's that no list: it passes the checks of the file, and holds no project.
    refusedWith(s, runArgs(s, ['--project', 'shop', '--list', '/private/etc/shells']), NOT_LISTED);
  });

  const opens = (l: string) => l.trimStart().startsWith('sysopen ');
  // What takes the list's place between the look at the name and the open.
  it.each<[string, (s: Project) => string]>([
    ['a link', (s) => `/bin/ln -sf '${s.dir}/other' '${s.list}'`],
    ['a pipe', (s) => `/bin/rm '${s.list}'; /usr/bin/mkfifo '${s.list}'`],
    ['a folder', (s) => `/bin/rm '${s.list}'; /bin/mkdir '${s.list}'`],
    ['a file others can write', (s) => `/bin/chmod 666 '${s.list}'`],
  ])('judges what it opened: %s put in its place just before is refused', (_n, swap) => {
    const s = project();
    writeFileSync(join(s.dir, 'other'), LIST);
    edit(s.copy, opens, (l) => `${swap(s)}\n${l}`);
    refusedWith(s, runArgs(s, args(s)), REFUSED);
  });

  it('reads the list once: one exchanged after it was opened changes nothing', () => {
    const s = project();
    writeFileSync(join(s.dir, 'other'), listOf(repo, 'project.shop.site=dash.other.example'));
    edit(s.copy, opens, (l) => `${l}\n/bin/mv -f '${s.dir}/other' '${s.list}'`);
    const r = runArgs(s, args(s));
    expect(r.code).toBe(0);
    expect(r.out).toContain(`whose page is ${SITE}.\n`);
    expect(r.out).not.toContain('dash.other.example');
  });

  it.each([
    ['broken off at the first question', ''],
    ['broken off at the second', `${KEY_ID}\n`],
    ['given an id of the wrong shape', `nope\n${KEY}\n`],
    ['given a secret of the wrong shape', `${KEY_ID}\nnope\n`],
  ])('leaves the old pair as it was when %s', (_n, input) => {
    const s = project();
    seedPair(s);
    const r = runArgs(s, args(s), input);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/not stored: /);
    expect(kept(s)).toEqual([OLD_ID, OLD_KEY]);
    expect(read(s, 'calls.log')).not.toMatch(/delete|add/);
  });

  it.each([
    ['the id item\'s add', `add ${ID_ITEM} 1`],
    ['the secret item\'s add', `add ${SECRET_ITEM} 1`],
    ['the id item\'s look-up after the store', `find ${ID_ITEM} 3`],
    ['the secret item\'s look-up after the store', `find ${SECRET_ITEM} 3`],
  ])('keeps neither item when %s fails', (_n, rule) => {
    const s = project();
    seedPair(s);
    for (const name of PLAIN) seed(s, name, 'plain');
    writeFileSync(join(s.logs, 'fail'), `${rule}\n`);
    const r = runArgs(s, args(s));
    expect(r.code).toBe(1);
    expect(last(r.out)).toBe(NONE_KEPT);
    expect(r.out).not.toMatch(/: stored/);
    expect(kept(s)).toEqual([null, null]);
    expect(PLAIN.map((n) => item(s, n))).toEqual(['plain', 'plain']);
  });

  it.each([ID_ITEM, SECRET_ITEM])('keeps neither item when the add of %s stores and then says it failed', (name) => {
    const s = project();
    seedPair(s);
    writeFileSync(join(s.logs, 'after'), `add ${name}\n`);
    const r = runArgs(s, args(s));
    expect(r.code).toBe(1);
    expect(last(r.out)).toBe(NONE_KEPT);
    expect(kept(s)).toEqual([null, null]);
  });

  it.each<[string, string[], (string | null)[]]>([
    ['the id item cannot be deleted', [`delete ${ID_ITEM} *`], [OLD_ID, null]],
    ['the secret item cannot be deleted', [`delete ${SECRET_ITEM} *`], [null, OLD_KEY]],
    ['neither item can be deleted', [`delete ${ID_ITEM} *`, `delete ${SECRET_ITEM} *`], [OLD_ID, OLD_KEY]],
    ['a new item cannot be taken back', [`delete ${ID_ITEM} 2`, `add ${SECRET_ITEM} 1`], [KEY_ID, null]],
    ['the id item\'s delete fails once', [`delete ${ID_ITEM} 1`], [OLD_ID, null]],
    ['the secret item\'s delete fails once', [`delete ${SECRET_ITEM} 1`], [null, OLD_KEY]],
    ['the look-up after the id item\'s delete fails', [`find ${ID_ITEM} 2`], [null, null]],
    ['the look-up after the secret item\'s delete fails', [`find ${SECRET_ITEM} 2`], [null, null]],
    ['the look-up after a new item was taken back fails', [`add ${SECRET_ITEM} 1`, `find ${ID_ITEM} 3`], [null, null]],
  ])('says part of a key may be there when %s, and never leaves a mixed pair', (_n, rules, after) => {
    const s = project();
    seedPair(s);
    writeFileSync(join(s.logs, 'fail'), `${rules.join('\n')}\n`);
    const r = runArgs(s, args(s));
    expect(r.code).toBe(1);
    expect(last(r.out)).toBe(LEFT);
    expect(r.out).not.toContain('shows no key');
    expect(kept(s)).toEqual(after);
    if (after[0] === OLD_ID || after[1] === OLD_KEY) expect(read(s, 'calls.log')).not.toContain('add');
  });

  // A keychain tool whose word is not what it did. The last line is held to what stands in the made-up keychain.
  it.each<[string, Record<string, string>, boolean, string, (string | null)[]]>([
    ['every call from the third on says there is none', { gone: '3' }, true, LEFT, [OLD_ID, OLD_KEY]],
    ['every call from the third on says there is none, with no old pair', { gone: '3' }, false, NONE_KEPT, [null, null]],
    // A keychain that answers so from the start looks like an empty one: the old pair stays, and the line says only what was shown.
    ['every call from the first on says there is none', { gone: '1' }, true, NONE_KEPT, [OLD_ID, OLD_KEY]],
    ['each delete says 0 and deletes nothing', { idle: `delete ${ID_ITEM} 0\ndelete ${SECRET_ITEM} 0\n` }, true, LEFT, [OLD_ID, OLD_KEY]],
    ['each delete says 44 and deletes nothing', { idle: `delete ${ID_ITEM} 44\ndelete ${SECRET_ITEM} 44\n` }, true, LEFT, [OLD_ID, OLD_KEY]],
    ['the secret item\'s delete says 0 and deletes nothing', { idle: `delete ${SECRET_ITEM} 0\n` }, true, LEFT, [null, OLD_KEY]],
    ['the secret item\'s delete says 44 and deletes nothing', { idle: `delete ${SECRET_ITEM} 44\n` }, true, LEFT, [null, OLD_KEY]],
    ['each delete says 0 and deletes nothing, with no old pair', { idle: `delete ${ID_ITEM} 0\ndelete ${SECRET_ITEM} 0\n` }, false, 'secret item: stored', [KEY_ID, KEY]],
    ['each delete says 44 and deletes nothing, with no old pair', { idle: `delete ${ID_ITEM} 44\ndelete ${SECRET_ITEM} 44\n` }, false, 'secret item: stored', [KEY_ID, KEY]],
    // An add that said 0 is taken as made: where the take-away then says there is none, nothing has shown it gone.
    ['each add says 0 and does nothing', { idle: `add ${ID_ITEM} 0\nadd ${SECRET_ITEM} 0\n` }, true, LEFT, [null, null]],
    ['each add says 0 and does nothing, with no old pair', { idle: `add ${ID_ITEM} 0\nadd ${SECRET_ITEM} 0\n` }, false, LEFT, [null, null]],
    ['the secret item\'s add says 0 and does nothing', { idle: `add ${SECRET_ITEM} 0\n` }, true, LEFT, [null, null]],
    ['the secret item\'s add says 0 and does nothing, with no old pair', { idle: `add ${SECRET_ITEM} 0\n` }, false, LEFT, [null, null]],
    ['a new item stays though its delete says 0', { idle: `delete ${ID_ITEM} 0\n`, after: `add ${ID_ITEM}\n` }, false, LEFT, [KEY_ID, null]],
  ])('says what the keychain has shown when %s', (_n, rules, old, line, after) => {
    const s = project();
    if (old) seedPair(s);
    for (const [name, text] of Object.entries(rules)) writeFileSync(join(s.logs, name), text);
    const r = runArgs(s, args(s));
    expect(last(r.out)).toBe(line);
    expect(r.code).toBe(line === LEFT || line === NONE_KEPT ? 1 : 0);
    expect(kept(s)).toEqual(after);
    if (old && line === LEFT && after[1] === OLD_KEY) expect(read(s, 'calls.log')).not.toContain('add');
  });

  it.each([true, false])('lets nothing that the keychain tool says reach the screen (old pair: %s)', (old) => {
    const s = project();
    if (old) seedPair(s);
    const r = runArgs(s, args(s));
    expect(r.code).toBe(0);
    expect(r.out + r.err).not.toContain('made-up-noise');
  });

  it('reads the secret without showing it', () => {
    // A run here has no terminal, so the word is held on the source.
    expect(readFileSync(script, 'utf8')).toMatch(/^read -rs secret /m);
  });

  it('names the keychain tool by its path only in the program line and behind -T', () => {
    const rest = readFileSync(script, 'utf8').split('\n').filter((l) => l !== SECURITY_LINE).join('\n').replaceAll('-T /usr/bin/security ', '');
    expect(rest).not.toContain('/usr/bin/security');
  });

  it('takes a list with another project whose id begins with its own, and shows its own site', () => {
    const s = project(listOf('project.shop.repo=/srv/shop', `project.shop.site=${SITE}`, 'project.shop-2.repo=/srv/two', 'project.shop-2.site=dash.other.example'));
    const r = runArgs(s, args(s));
    expect(r.code).toBe(0);
    expect(r.out).toContain(`For the project shop, whose page is ${SITE}.\n`);
    expect(r.out).not.toContain('dash.other.example');
  });

  it.each([
    ['another project beside it has the site', listOf('project.shop.repo=/srv/shop', 'project.shop-2.repo=/srv/two', `project.shop-2.site=${SITE}`)],
    ['its site line has something before it', listOf('project.shop.repo=/srv/shop', `x project.shop.site=${SITE}`)],
    ['its site line has a space before it', listOf('project.shop.repo=/srv/shop', ` project.shop.site=${SITE}`)],
  ])('takes no line but the project\'s own: %s', (_n, list) => {
    const s = project(list);
    refusedWith(s, runArgs(s, args(s)), NOT_LISTED);
  });

  it.each([
    ['of either item before it asks', [`find ${ID_ITEM} 1`, `find ${SECRET_ITEM} 1`]],
    ['of one item before it asks', [`find ${ID_ITEM} 1`]],
  ])('stores the new pair when the look-up %s fails', (_n, rules) => {
    const s = project();
    seedPair(s);
    writeFileSync(join(s.logs, 'fail'), `${rules.join('\n')}\n`);
    const r = runArgs(s, args(s));
    expect(r.code).toBe(0);
    expect(kept(s)).toEqual([KEY_ID, KEY]);
  });

  it.each(['INT', 'TERM', 'HUP', 'QUIT'].flatMap((sig) => [
    [sig, 'delete', ID_ITEM], [sig, 'add', ID_ITEM], [sig, 'add', SECRET_ITEM], [sig, 'find', 'after'],
  ] as const))('is not stopped half way by %s at the %s of %s', (sig, verb, name) => {
    const s = project();
    seedPair(s);
    if (name === 'after') {
      // Only the look-ups after the stores: the signal file is written by the first delete.
      edit(join(s.bin, 'security'), (x) => x.startsWith('  delete) '), (x) => x.replace('delete) ', `delete) printf '%s\\n' 'find ${SECRET_ITEM} ${sig}' > "$L/signal"; `));
    } else {
      writeFileSync(join(s.logs, 'signal'), `${verb} ${name} ${sig}\n`);
    }
    const r = runArgs(s, args(s));
    expect(r.code).toBe(0);
    expect(kept(s)).toEqual([KEY_ID, KEY]);
  });

  it('keeps the values out of every child\'s environment, even when the caller exports the same names', () => {
    const s = project();
    const planted = { id: 'planted', secret: 'planted', services: 'planted', values: 'planted', pid: 'planted', site: 'planted', line: 'planted' };
    const r = runArgs(s, args(s), undefined, planted);
    expect(r.code).toBe(0);
    expect(read(s, 'env.log').length).toBeGreaterThan(0);
    expect(read(s, 'env.log')).not.toMatch(/^(id|secret|values)=(?!planted)/m);
  });
});
