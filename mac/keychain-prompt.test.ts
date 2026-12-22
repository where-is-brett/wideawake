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
