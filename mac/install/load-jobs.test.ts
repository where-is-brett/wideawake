import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

// The installer's launchd step, load_jobs <uid> <agents folder>, run from a copy of the installer that is
// sourced (the entry part does not run) and finds a fake launchctl first on PATH. The fake logs every call,
// prints <fake>/disabled.out for print-disabled with the exit code in <fake>/disabled.rc, and fails
// bootstrap when <fake>/bootstrap.rc holds a code.
const INSTALLER = join(import.meta.dirname, 'wideawake-install');
const TABLE_LINE = 'readonly ZSH=/bin/zsh ENV=/usr/bin/env SUDO=/usr/bin/sudo MKTEMP=/usr/bin/mktemp SHA=/sbin/sha256 CP=/bin/cp RM=/bin/rm MV=/bin/mv MKDIR=/bin/mkdir CHMOD=/bin/chmod CHOWN=/usr/sbin/chown LAUNCHCTL=/bin/launchctl SAFE_PATH=/usr/bin:/bin:/usr/sbin:/sbin';
const AGENTS = '/made-up/LaunchAgents';
const WAKE = 'local.wideawake.wake';
const COURIER = 'local.wideawake.courier';

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loadjobs-')));
  const fakes = join(root, 'fakes');
  mkdirSync(fakes);
  const log = join(root, 'calls.log');
  writeFileSync(join(fakes, 'launchctl'), `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
case "$1" in
  print-disabled) [ -f '${root}/disabled.out' ] && cat '${root}/disabled.out'; [ -f '${root}/disabled.rc' ] && exit "$(cat '${root}/disabled.rc')"; exit 0 ;;
  bootstrap) [ -f '${root}/bootstrap.rc' ] && exit "$(cat '${root}/bootstrap.rc')"; exit 0 ;;
  *) exit 0 ;;
esac
`);
  chmodSync(join(fakes, 'launchctl'), 0o755);
  const lines = readFileSync(INSTALLER, 'utf8').split('\n');
  const at = lines.flatMap((l, i) => (l === TABLE_LINE ? [i] : []));
  if (at.length !== 1) throw new Error(`expected one program-table line, found ${at.length}`);
  lines[at[0]!] = TABLE_LINE.replace('LAUNCHCTL=/bin/launchctl', 'LAUNCHCTL=launchctl');
  const p = lines.flatMap((l, i) => (l === 'path=()' ? [i] : []));
  if (p.length !== 1) throw new Error('expected one path=() line');
  lines[p[0]!] = 'path=(${(s.:.)PATH})';
  const copy = join(root, 'wideawake-install');
  writeFileSync(copy, lines.join('\n'));
  return {
    disabled(text: string, rc = 0) { writeFileSync(join(root, 'disabled.out'), text); writeFileSync(join(root, 'disabled.rc'), String(rc)); },
    bootstrapFails(rc = 5) { writeFileSync(join(root, 'bootstrap.rc'), String(rc)); },
    run(uid = '501') {
      const r = spawnSync('/usr/bin/env', ['-i', `PATH=${fakes}:/usr/bin:/bin`, '/bin/zsh', '-f', '-c', 'source "$1" && load_jobs "$2" "$3"', '_', copy, uid, AGENTS], { encoding: 'utf8', timeout: 30_000 });
      return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
    },
    calls() { return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l !== '') : []; },
  };
}

const list = (...entries: string[]) => `\tdisabled services = {\n${entries.map((e) => `\t\t${e}\n`).join('')}\t}\n`;
const disabledLine = (label: string) => `disabled: ${label} is disabled in launchd for uid 501, so the installer did not load it and it will not load at any login`;
const enableLine = (label: string) => `to enable it, in that account: launchctl enable gui/501/${label} (it then loads at the next login, or at once with: launchctl bootstrap gui/501 ${AGENTS}/${label}.plist)`;

describe('the installer\'s launchd step and a disabled job', () => {
  test('a job launchd holds as disabled: a distinct line naming it and the one line that enables it; no bootstrap, no "next login" line, nothing enabled', () => {
    const w = world();
    w.disabled(list('"com.example.other" => disabled', `"${WAKE}" => disabled`, `"${COURIER}" => enabled`));
    const r = w.run();
    expect(r.code).toBe(0);
    expect(r.out.split('\n').filter((l) => l !== '')).toEqual([disabledLine(WAKE), enableLine(WAKE)]);
    const calls = w.calls();
    expect(calls).toContain(`bootstrap gui/501 ${AGENTS}/${COURIER}.plist`);
    expect(calls).not.toContain(`bootstrap gui/501 ${AGENTS}/${WAKE}.plist`);
    // a disabled job that is loaded is left loaded: no bootout either
    expect(calls).not.toContain(`bootout gui/501/${WAKE}`);
    expect(calls).toContain(`bootout gui/501/${COURIER}`);
    expect(calls.some((c) => c.startsWith('enable'))).toBe(false);
  });

  test('the older form, "=> true", is disabled too; "=> false" is not', () => {
    const w = world();
    w.disabled(list(`"${WAKE}" => true`, `"${COURIER}" => false`));
    const r = w.run();
    expect(r.out.split('\n').filter((l) => l !== '')).toEqual([disabledLine(WAKE), enableLine(WAKE)]);
    expect(w.calls()).toContain(`bootstrap gui/501 ${AGENTS}/${COURIER}.plist`);
  });

  test('both jobs disabled: two pairs of lines, courier first, and no bootstrap at all', () => {
    const w = world();
    w.disabled(list(`"${WAKE}" => disabled`, `"${COURIER}" => disabled`));
    const r = w.run();
    expect(r.out.split('\n').filter((l) => l !== '')).toEqual([disabledLine(COURIER), enableLine(COURIER), disabledLine(WAKE), enableLine(WAKE)]);
    expect(w.calls().some((c) => c.startsWith('bootstrap'))).toBe(false);
  });

  test('only the exact label counts: a longer or prefixed label that is disabled leaves our jobs alone', () => {
    const w = world();
    w.disabled(list(`"${WAKE}2" => disabled`, `"x.${WAKE}" => disabled`, `"${COURIER}.old" => disabled`));
    const r = w.run();
    expect(r.out).toBe('');
    expect(w.calls().filter((c) => c.startsWith('bootstrap'))).toEqual([`bootstrap gui/501 ${AGENTS}/${COURIER}.plist`, `bootstrap gui/501 ${AGENTS}/${WAKE}.plist`]);
  });

  test('an enabled job that fails to bootstrap still says it will load at the next login, as before', () => {
    const w = world();
    w.disabled(list(`"${WAKE}" => enabled`));
    w.bootstrapFails();
    const r = w.run();
    expect(r.out.split('\n').filter((l) => l !== '')).toEqual(["will load at that account's next login", "will load at that account's next login"]);
  });

  test('a disabled list that cannot be read: a line saying so, with the command to read it, and the bootstrap is still tried', () => {
    const w = world();
    w.disabled('', 1);
    const r = w.run();
    expect(r.out.split('\n').filter((l) => l !== '')).toEqual([
      "could not read launchd's disabled list for uid 501, so a disabled job would not show here; check with: launchctl print-disabled gui/501",
    ]);
    expect(w.calls().filter((c) => c.startsWith('bootstrap'))).toHaveLength(2);
  });

  test('the disabled list is read once, for the account\'s gui domain, before any bootstrap', () => {
    const w = world();
    w.disabled(list());
    w.run();
    const calls = w.calls();
    expect(calls.filter((c) => c.startsWith('print-disabled'))).toEqual(['print-disabled gui/501']);
    expect(calls.indexOf('print-disabled gui/501')).toBeLessThan(calls.findIndex((c) => c.startsWith('bootstrap')));
  });
});
