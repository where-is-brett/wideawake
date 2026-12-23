import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

// The one program-table line at the top of an installed script. A test copy rewrites this line, the path=() line, the courier's line that names the folder of the wake job and, when asked, its stops line, and nothing else.
const TABLE_LINE = 'readonly CURL=/usr/bin/curl SECURITY=/usr/bin/security PLUTIL=/usr/bin/plutil ID=/usr/bin/id LAUNCHCTL=/bin/launchctl';
const BARE_LINE = 'readonly CURL=curl SECURITY=security PLUTIL=plutil ID=id LAUNCHCTL=launchctl';
// The courier's one stops line, as shipped. A test copy keeps it unless the test asks for a lifted clock or for stops of its own.
export const STOPS_LINE = 'readonly STOP_DISPLAY=20 STOP_BODY=20';
// The courier's line for the folder of the wake job, as shipped. A test copy never looks into the Mac's own folder.
const AGENTS_LINE = 'readonly WAKE_AGENTS=/Library/LaunchAgents';
export const LIFTED_SECONDS = 600;
export type Stops = 'lifted' | 'real' | { display: number; body: number };

/** Copies the script into `dir`, with its program-table line bare, its path=() line taking the test PATH, its stops line as `stops` asks (as shipped by default) and, for the courier, `agents` as the folder of the wake job (by default a folder beside `dir`). Returns the copy's path. */
export function testCopy(script: string, dir: string, stops: Stops = 'real', agents = join(dirname(dir), 'agents')): string {
  const lines = readFileSync(script, 'utf8').split('\n');
  const at = lines.flatMap((l, i) => (l === TABLE_LINE ? [i] : []));
  if (at.length !== 1) throw new Error(`${script}: expected exactly one program-table line, found ${at.length}`);
  lines[at[0]!] = BARE_LINE;
  // The script empties its own path first; the copy takes the test PATH (the fakes first) instead.
  const empty = lines.flatMap((l, i) => (l === "path=()" ? [i] : []));
  if (empty.length !== 1) throw new Error(`${script}: expected exactly one path=() line, found ${empty.length}`);
  lines[empty[0]!] = "path=(${(s.:.)PATH})";
  if (basename(script) === 'courier') {
    const a = lines.flatMap((l, i) => (l === AGENTS_LINE ? [i] : []));
    if (a.length !== 1) throw new Error(`${script}: expected exactly one wake folder line, found ${a.length}`);
    lines[a[0]!] = `readonly WAKE_AGENTS='${agents}'`;
  }
  if (stops !== 'real') {
    const s = lines.flatMap((l, i) => (l === STOPS_LINE ? [i] : []));
    if (s.length !== 1) throw new Error(`${script}: expected exactly one stops line, found ${s.length}`);
    const v = stops === 'lifted' ? { display: LIFTED_SECONDS, body: LIFTED_SECONDS } : stops;
    if (![v.display, v.body].every((n) => Number.isInteger(n) && n > 0)) throw new Error('stops must be whole seconds above 0');
    lines[s[0]!] = `readonly STOP_DISPLAY=${v.display} STOP_BODY=${v.body}`;
  }
  mkdirSync(dir, { recursive: true });
  const copy = join(dir, basename(script));
  writeFileSync(copy, lines.join('\n'));
  chmodSync(copy, 0o755);
  return copy;
}

// The default `launchctl` fake: an empty disabled list for `print-disabled`, success for `print`. No test ever reaches the real one.
const DEFAULT_LAUNCHCTL = `case "$1" in
  print-disabled) printf 'disabled services = {\\n}\\n' ;;
esac
exit 0`;

// macOS holds the first start of a script whose text it has not seen for about 0.2 s, and most stand-ins hold the row's own folder.
const AS_SH = '#!/bin/sh\n. "$0.body"\n';

/** Writes one stand-in at `file`. A `/bin/sh` one is two files: its text in `<file>.body`, and `<file>` with the same bytes every time, which reads it in. A text with another first line is written as it is. */
export function writeStandIn(file: string, text: string): void {
  const whole = text.startsWith('#!') ? text : `#!/bin/sh\n${text}\n`;
  if (whole.startsWith('#!/bin/sh\n')) writeFileSync(`${file}.body`, whole);
  writeFileSync(file, whole.startsWith('#!/bin/sh\n') ? AS_SH : whole);
  chmodSync(file, 0o755);
}

/** Writes executable fakes into `<dir>/fakes` (name -> script text) and returns that folder. A `launchctl` fake is always there; one given replaces the default. */
export function fakeBin(dir: string, fakes: Record<string, string>): string {
  const bin = join(dir, 'fakes');
  mkdirSync(bin, { recursive: true });
  for (const [name, text] of Object.entries({ launchctl: DEFAULT_LAUNCHCTL, ...fakes })) writeStandIn(join(bin, name), text);
  return bin;
}

/** A fake `plutil` that appends its arguments, one call a line, to `log` and runs the real one. A line break inside an argument is logged as a space, so the lines count the starts. */
export function passThroughPlutil(log: string): string {
  return `#!/bin/sh
line="$*"
nl='
'
while :; do
  case $line in
    *"$nl"*) line="\${line%%"$nl"*} \${line#*"$nl"}" ;;
    *) break ;;
  esac
done
printf '%s\\n' "$line" >> '${log}'
exec /usr/bin/plutil "$@"
`;
}

export interface RunOptions {
  path: string;
  home: string;
  cwd: string;
  env?: Record<string, string>;
  /** Milliseconds before the run is killed; 120,000 when not given. */
  timeout?: number;
}

/** Runs the copy as launchd does: `env -i PATH=<fakes>:/usr/bin:/bin HOME=<home> /bin/zsh -f <copy> <args>`. */
export function runZsh(copy: string, args: string[], o: RunOptions): { code: number; out: string; err: string } {
  const extra = Object.entries(o.env ?? {}).map(([k, v]) => `${k}=${v}`);
  const r = spawnSync('/usr/bin/env', ['-i', `PATH=${o.path}:/usr/bin:/bin`, `HOME=${o.home}`, ...extra, '/bin/zsh', '-f', copy, ...args], {
    cwd: o.cwd,
    encoding: 'utf8',
    timeout: o.timeout ?? 120_000,
  });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}
