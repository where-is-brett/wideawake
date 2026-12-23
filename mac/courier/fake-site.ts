import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeBin, runZsh, testCopy } from './harness.ts';
import { smallDisplay } from './small-display.ts';
import type { Stops } from './harness.ts';

// The stage-1 tests' own copy of the run's fakes and world, so the approved courier.test.ts is not touched.
// Nothing here talks to a network or the real keychain.

const script = join(import.meta.dirname, 'courier');
export const KEY = 'a'.repeat(64);
export const KEY_ID = `${'b'.repeat(32)}.access`;
export const HOST = 'dashboard.example.test';

/**
 * A curl stand-in. Answers by route from `canned`: `<METHOD>_mac_<route>.body`, `.code` and `.codes` (one status a call, first line
 * first), and a hook `hook_<METHOD>_mac_<route>.sh`. Logs to `logs`: every call's arguments to args.log, its standard input to
 * stdin.log, its sent body to bodies.log, "<METHOD> <route>" to calls.log, and every -H value, as "<METHOD> <route> <value>", to headers.log.
 * Also: "<ms> start|end <METHOD> <route>" to times.log (a request's start, and its answer); `<METHOD>_mac_<route>.holds` (one
 * line a call, "<seconds|hdr> [touch file]": the answer waits that long, or until the touch file exists); and `.bodies` (one
 * whole body a call, then `.body`, then the default).
 */
export function fakeCurl(canned: string, logs: string): string {
  return `#!/bin/sh
canned='${canned}'
logs='${logs}'
out=; url=; method=; body=; prev=; heads=
for a in "$@"; do
  case $prev in
    -o) out=$a ;;
    -X) method=$a ;;
    --data-binary) body=\${a#@} ;;
    -H) heads="$heads$a
" ;;
  esac
  case $a in https://*) url=$a ;; esac
  prev=$a
done
printf '%s\\n' "$*" >> "$logs/args.log"
cat >> "$logs/stdin.log"
printf '%s\\n' '---' >> "$logs/stdin.log"
if [ -n "$body" ]; then
  cat "$body" >> "$logs/bodies.log"
  printf '\\n%s\\n' '---' >> "$logs/bodies.log"
  [ -n "$method" ] || method=POST
fi
[ -n "$method" ] || method=GET
route=\${url#https://*/mac/}
printf '%s %s\\n' "$method" "$route" >> "$logs/calls.log"
printf '%s' "$heads" | while IFS= read -r h; do
  [ -z "$h" ] || printf '%s %s %s\\n' "$method" "$route" "$h" >> "$logs/headers.log"
done
now() { /usr/bin/perl -MTime::HiRes=time -e 'printf "%d", time() * 1000'; }
printf '%s start %s %s\\n' "$(now)" "$method" "$route" >> "$logs/times.log"
holdhdr=$(printf '%s' "$heads" | sed -n 's/^Wideawake-Hold: //p')
key=\${method}_mac_$route
code=200
case $key in PUT_mac_display|POST_mac_settle) code=204 ;; POST_mac_replies) code=201 ;; esac
if [ -s "$canned/$key.codes" ]; then
  code=$(head -n 1 "$canned/$key.codes")
  tail -n +2 "$canned/$key.codes" > "$canned/$key.codes.next"
  mv "$canned/$key.codes.next" "$canned/$key.codes"
elif [ -f "$canned/$key.code" ]; then
  code=$(cat "$canned/$key.code")
fi
[ ! -f "$canned/hook_$key.sh" ] || sh "$canned/hook_$key.sh"
if [ -s "$canned/$key.holds" ]; then
  # A hold, one line a call, first line first: "<seconds or hdr> [touch file]". The answer comes after that many seconds
  # (hdr: the seconds the request's Wideawake-Hold asked for), or at once when the touch file appears.
  hline=$(head -n 1 "$canned/$key.holds")
  tail -n +2 "$canned/$key.holds" > "$canned/$key.holds.next"
  mv "$canned/$key.holds.next" "$canned/$key.holds"
  set -- $hline
  hsecs=$1
  htouch=\${2-}
  [ "$hsecs" != hdr ] || hsecs=$holdhdr
  case $hsecs in ''|*[!0-9]*) hsecs=0 ;; esac
  hend=$(( $(now) + hsecs * 1000 ))
  while [ "$(now)" -lt "$hend" ]; do
    [ -z "$htouch" ] || [ ! -e "$htouch" ] || break
    sleep 0.1
  done
fi
if [ -s "$canned/$key.bodies" ]; then
  # One whole body a call, first line first; once they are used up the .body file (or the default) answers.
  head -n 1 "$canned/$key.bodies" > "$canned/$key.body.once"
  tail -n +2 "$canned/$key.bodies" > "$canned/$key.bodies.next"
  mv "$canned/$key.bodies.next" "$canned/$key.bodies"
  once="$canned/$key.body.once"
else
  once=
fi
if [ -n "$out" ]; then
  src=
  if [ -n "$once" ]; then src=$once
  elif [ -f "$canned/$key.body" ]; then src="$canned/$key.body"
  elif [ "$key" = GET_mac_waiting ]; then printf %s '{"messages":0}' > "$canned/waiting.default"; src="$canned/waiting.default"; fi
  if [ -n "$src" ]; then
    case $out in
      /dev/fd/*) n=\${out#/dev/fd/}; eval "cat \\"\$src\\" >&\$n" ;;
      *) cat "$src" > "$out" ;;
    esac
  fi
fi
printf '%s end %s %s\\n' "$(now)" "$method" "$route" >> "$logs/times.log"
printf '%s' "$code"
`;
}

export const fakeSecurity = (canned: string): string => `#!/bin/sh
[ ! -f '${canned}/hook_security.sh' ] || sh '${canned}/hook_security.sh'
svc=
prev=
for a in "$@"; do
  [ "$prev" = -s ] && svc=$a
  prev=$a
done
case $svc in
  wideawake-mac-id) printf '%s\\n' '${KEY_ID}' ;;
  wideawake-mac-secret) printf '%s\\n' '${KEY}' ;;
  *) exit 44 ;;
esac
`;

/** A pass-through plutil that sleeps before each call, so the clock passes a short stop. */
export const SLEEPING_PLUTIL = `#!/bin/sh
sleep 0.2
exec /usr/bin/plutil "$@"
`;

/** For a display the clock stops: 3 s on the one start that reads the table, 0.2 s on each other. */
export const SLOW_TABLE_PLUTIL = `#!/bin/sh
if [ "$1" = -convert ] && [ "$3" = -r ]; then sleep 3; else sleep 0.2; fi
exec /usr/bin/plutil "$@"
`;

export interface Stage1Opts {
  /** The courier's clock: 'real' (as shipped, the default), 'lifted', or stops of the test's own. */
  stops?: Stops;
  fakes?: Record<string, string>;
  /** Lines appended to the six settings lines (for instance `heavy=on`). */
  extraSettings?: string[];
}

const roots: string[] = [];
let copies = 0;
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/** The same helpers as courier.test.ts's `world()`, with `o.stops` passed to the copy, a calls list and an `as` for a run under other stops. */
export function stage1World(o: Stage1Opts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'wideawake-courier-stage1-run-'));
  roots.push(root);
  const home = join(root, 'home');
  const base = join(home, 'wideawake');
  const canned = join(root, 'canned');
  const logs = join(root, 'logs');
  // The folder the copies look for the wake job in, in place of the Mac's own.
  const agents = join(root, 'agents');
  mkdirSync(home);
  mkdirSync(canned);
  mkdirSync(logs);
  mkdirSync(agents);
  const settingsLines = [
    `uid=${process.getuid!()}`,
    'user=tester',
    `home=${home}`,
    `base=${base}`,
    `host=${HOST}`,
    `claude=${home}/.local/bin/claude`,
    ...(o.extraSettings ?? []),
  ];
  const makeCopy = (stops: Stops) => {
    const dir = join(root, `bin${copies++}`);
    const copy = testCopy(script, dir, stops, agents);
    const settingsFile = join(dir, 'settings');
    writeFileSync(settingsFile, `${settingsLines.join('\n')}\n`);
    chmodSync(settingsFile, 0o644);
    return copy;
  };
  const baseFakes = { curl: fakeCurl(canned, logs), security: fakeSecurity(canned) };
  const path = fakeBin(root, { ...baseFakes, ...o.fakes });
  const copy = makeCopy(o.stops ?? 'real');
  const w = {
    root, home, base, canned, logs, agents, copy, path,
    spool: join(base, 'spool'),
    state: join(base, 'state'),
    log: join(base, 'log', 'courier.log'),
    can(name: string, text: string) { writeFileSync(join(canned, name), text); },
    dirs() {
      for (const d of ['spool/outbox', 'state', 'log']) mkdirSync(join(base, d), { recursive: true, mode: 0o700 });
    },
    run(env: Record<string, string> = {}) {
      return runZsh(copy, [], { path, home, cwd: root, env });
    },
    /** One run under another clock and other fakes (the sleeping plutil is `{ plutil: SLEEPING_PLUTIL }`), in the same folders. */
    runAs(stops: Stops, fakes: Record<string, string> = {}) {
      const bin = fakeBin(join(root, `fakes${copies}`), { ...baseFakes, ...fakes });
      return runZsh(makeCopy(stops), [], { path: bin, home, cwd: root });
    },
    logText() { return existsSync(w.log) ? readFileSync(w.log, 'utf8') : ''; },
    lastLine() {
      const t = w.logText().trimEnd().split('\n');
      return t[t.length - 1] ?? '';
    },
    field(name: string) {
      const m = new RegExp(`(?:^| )${name}=(\\S*)`).exec(w.lastLine());
      return m ? m[1] : undefined;
    },
    logFile(name: string) { return existsSync(join(logs, name)) ? readFileSync(join(logs, name), 'utf8') : ''; },
    /** Every call's curl arguments, one a line. */
    calls() { return w.logFile('args.log').split('\n').filter((l) => l !== ''); },
    /** Every call as "<METHOD> <route>", in order. */
    sent() { return w.logFile('calls.log').split('\n').filter((l) => l !== ''); },
    count(call: string) { return w.sent().filter((c) => c === call).length; },
    /** Every -H value sent, as "<METHOD> <route> <value>". */
    headers() { return w.logFile('headers.log').split('\n').filter((l) => l !== ''); },
    outbox(name: string, text: string) {
      w.dirs();
      writeFileSync(join(w.spool, 'outbox', name), text);
    },
    outboxNames() { return readdirSync(join(w.spool, 'outbox')).sort(); },
    spoolFile(name: string) { const f = join(w.spool, name); return existsSync(f) ? readFileSync(f, 'utf8') : undefined; },
    stateFile(name: string) { const f = join(w.state, name); return existsSync(f) ? readFileSync(f, 'utf8') : undefined; },
    display(d: unknown = smallDisplay) {
      w.dirs();
      writeFileSync(join(w.spool, 'display.json'), typeof d === 'string' ? d : JSON.stringify(d));
    },
  };
  w.dirs();
  return w;
}
