import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import { DEV_TOOLS } from '../../core/scripts/test/dev-tools.mjs';
import { base64urlEncode, fingerprint } from '../../format/contract.js';
import { madeUpKey } from '../../format/test-p256.ts';

// What only a terminal can show: the installer is driven through /usr/bin/expect, in its test form, started by
// a shell that afterwards says the code, whether the terminal's settings are as before, and what was left on
// the input. Where no terminal can be had, as in a sandbox, these rows are skipped by name.
const INSTALLER = join(import.meta.dirname, 'answer-keys-install');
const EXPECT = '/usr/bin/expect';
const probe = spawnSync(EXPECT, ['-c', 'spawn -noecho /bin/stty -g; expect eof; exit [lindex [wait] 3]'], { encoding: 'utf8', timeout: 20_000 });

type Probe = { status: number | null; stdout: string | null; stderr: string | null; error?: Error };
type Decision = { kind: 'run' } | { kind: 'skip' | 'fail'; reason: string };

/** Run the rows at a terminal, skip them, or fail: on GitHub they must run, so nothing is skipped there. */
function atTerminal(p: Probe, env: Record<string, string | undefined>): Decision {
  if (p.status === 0 && /^[0-9a-z=:]+\s*$/.test(p.stdout ?? '')) return { kind: 'run' };
  const why = (p.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? 'no end within the time limit' : p.error ? p.error.message : `exit ${p.status}`;
  // One line, with nothing in it that moves a cursor or puts the text in another order.
  const said = `${why}: ${p.stdout ?? ''} ${p.stderr ?? ''}`.replace(/[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  const reason = `no terminal can be had: ${said}`.slice(0, 200);
  return env.GITHUB_ACTIONS === 'true' ? { kind: 'fail', reason: `these rows must run here; ${reason}` } : { kind: 'skip', reason };
}
const HERE = atTerminal(probe, process.env);

const Q_CODE = 'The code your phone shows, typed by hand:';
const Q_KEY = 'The public key, the 122 characters after "spki": that "wideawake answer-key" prints:';
const MANY_LINES = 'refused: more than one line was pasted';
const NOT_A_CODE = 'refused: that is not a code of 20 characters';
const NOT_THE_KEY = 'refused: this is not the key your phone made';

const CR = String.fromCharCode(13);
const INTERRUPT = String.fromCharCode(3);
const END_OF_INPUT = String.fromCharCode(4);
const SUSPEND = String.fromCharCode(26);
const STOP_OUTPUT = String.fromCharCode(19);
const START_OUTPUT = String.fromCharCode(17);
const BACKSPACE = String.fromCharCode(127);
const ESCAPE = String.fromCharCode(27);
const BELL = String.fromCharCode(7);

type Key = { fingerprint: string; spki: string };
async function newKey(): Promise<Key> {
  const k = await madeUpKey();
  return { fingerprint: await fingerprint(k.spki, async (b: Uint8Array) => createHash('sha256').update(b).digest()), spki: base64urlEncode(k.spki) };
}
let A: Key;
let B: Key;
beforeAll(async () => {
  [A, B] = [await newKey(), await newKey()];
});

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
function temp(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'ak-terminal-')));
  made.push(d);
  chmodSync(d, 0o755);
  return d;
}
function folders(root: string, rel: string): string {
  let at = root;
  for (const part of rel.split('/')) {
    at = join(at, part);
    if (!existsSync(at)) {
      mkdirSync(at);
      chmodSync(at, 0o755);
    }
  }
  return at;
}

// Each step is one line of Tcl. Texts go as hex, so that nothing in them is read as Tcl.
const hex = (text: string) => Buffer.from(text, 'latin1').toString('hex');
const await_ = (text: string) => `await ${hex(text)}`;
const send = (text: string) => `put ${hex(text)}`;
// For so many seconds the run must neither say its code nor end.
const stillThere = (seconds: number) => `expect -timeout ${seconds} -ex code= {puts ENDED-EARLY; exit 98} eof {puts ENDED-EARLY; exit 98} timeout {}`;
// The cases are words of the command: inside braces on one line, expect would take them all as one text to match.
const TCL = [
  'set timeout 20',
  'if {[lindex $argv 0] eq "--"} { set argv [lrange $argv 1 end] }',
  'spawn -noecho /bin/sh {*}$argv',
  'proc await {h} { global spawn_id; set p [binary format H* $h]; expect -ex $p {} timeout {puts TIMEOUT; exit 99} eof {puts ENDED-EARLY; exit 98} }',
  'proc put {h} { global spawn_id; send -- [binary format H* $h] }',
];
const TAIL = 'expect eof {} timeout {puts TIMEOUT; exit 99}';
const DRIVER = [
  // The kernel sets PENDIN (0x20000000 of lflag) itself when a terminal goes back to line mode, until the next read.
  'no_pendin() { lf=${1#*:lflag=}; lf=${lf%%:*}; echo "${1%%:lflag=*}:lflag=$(printf %x $((0x$lf & ~0x20000000)))${1#*:lflag=$lf}"; }',
  // A row may start from a terminal that is set otherwise.
  'if [ -n "$START" ]; then /bin/stty $START; fi',
  'before=$(/bin/stty -g)',
  'echo ready-for-run',
  // A row that types before the installer is there holds its start back.
  '/bin/sleep "$HOLD"',
  // The number printed is the installer's own: the shell that says it becomes the installer.
  '/bin/sh -c \'echo "pid=$$"; exec "$0" "$@"\' "$@"',
  'code=$?',
  'after=$(/bin/stty -g)',
  'echo "code=$code"',
  'if [ "$(no_pendin "$before")" = "$(no_pendin "$after")" ]; then echo stty=same; else echo stty=changed; echo "before $before"; echo "after $after"; fi',
  // Whatever is left, a part of a line too: read key by key until a second passes with nothing.
  '/bin/stty -icanon -echo min 0 time 10',
  'echo left-begin',
  '/bin/cat',
  'echo left-end',
];

let prefix = '';
let file = '';
let work = '';
beforeEach(() => {
  prefix = temp();
  work = temp();
  const to = join(folders(prefix, 'dist/mac/install'), 'answer-keys-install');
  if (existsSync(INSTALLER)) {
    copyFileSync(INSTALLER, to);
    chmodSync(to, 0o755);
  }
  folders(prefix, 'Library');
  file = join(prefix, 'Library', 'Wideawake', 'shop', 'answer-keys.json');
});

const written = () => JSON.parse(readFileSync(file, 'utf8')) as (Key & { from: string; until: string | null })[];

/** One run in a terminal, of this installer or of the command given. Gives what the terminal showed, the code, the settings and what was left. */
function terminal(steps: string[], hold = 0, o: { start?: string; end?: boolean; command?: string[] } = {}) {
  const script = join(work, 'steps.exp');
  const driver = join(work, 'driver.sh');
  writeFileSync(script, `${[...TCL, ...steps, TAIL].join('\n')}\n`);
  writeFileSync(driver, `${DRIVER.join('\n')}\n`);
  const installer = join(prefix, 'dist', 'mac', 'install', 'answer-keys-install');
  const args = [driver, ...(o.command ?? [installer, '--as-is', '--prefix', prefix, '--project', 'shop', '--zone', 'Pacific/Auckland', '--sessions-user', 'daemon', ...(o.end ? ['--end'] : [])])];
  const r = spawnSync(EXPECT, ['-f', script, '--', ...args], { encoding: 'utf8', timeout: 60_000, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: work, TERM: 'dumb', HOLD: String(hold), START: o.start ?? '' } });
  const out = (r.stdout ?? '').replaceAll(CR, '');
  expect({ error: r.error, status: r.status }, out + r.stderr).toEqual({ error: undefined, status: 0 });
  const code = Number(/^code=(\d+)$/m.exec(out)?.[1] ?? -1);
  const left = /left-begin\n([\s\S]*)left-end/.exec(out)?.[1];
  const shown = out.slice(0, out.indexOf('code='));
  return { out, shown, code, left, settings: /^stty=(\w+)$/m.exec(out)?.[1] };
}

/** A run that changed nothing, gave the terminal back as it was and left nothing for the shell. */
function stopped(r: ReturnType<typeof terminal>, code: number, line?: string): void {
  expect({ code: r.code, settings: r.settings, left: r.left }, r.out).toEqual({ code, settings: 'same', left: '' });
  if (line !== undefined) expect(r.shown).toContain(line);
  expect(existsSync(file)).toBe(false);
  expect(existsSync(join(prefix, 'Library', 'Wideawake'))).toBe(false);
}

describe('whether the rows at a terminal run', () => {
  const good: Probe = { status: 0, stdout: 'gfmt1:cflag=4b00:lflag=5cb\n', stderr: '' };
  const none: Probe = { status: 1, stdout: '', stderr: `The system has no more ptys.${String.fromCharCode(27)}[0m\nAsk your administrator. ${'x'.repeat(300)}` };

  test('with a terminal they run, on GitHub too', () => {
    expect(atTerminal(good, {})).toEqual({ kind: 'run' });
    expect(atTerminal(good, { GITHUB_ACTIONS: 'true' })).toEqual({ kind: 'run' });
  });

  test('without one they are skipped, and the reason says on one line what the probe met', () => {
    const d = atTerminal(none, {});
    expect(d.kind).toBe('skip');
    const reason = d.kind === 'run' ? '' : d.reason;
    expect(reason).toContain('exit 1: The system has no more ptys.');
    expect(reason).not.toMatch(/[\p{Cc}\p{Zl}\p{Zp}]/u);
    expect(reason.length).toBe(200);
    const late = atTerminal({ status: null, stdout: '', stderr: '', error: Object.assign(new Error('spawnSync ETIMEDOUT'), { code: 'ETIMEDOUT' }) }, {});
    expect(late).toEqual({ kind: 'skip', reason: 'no terminal can be had: no end within the time limit:' });
  });

  test('on GitHub a run without one fails, with the same reason', () => {
    const skipped = atTerminal(none, {});
    expect(atTerminal(none, { GITHUB_ACTIONS: 'true' })).toEqual({ kind: 'fail', reason: `these rows must run here; ${skipped.kind === 'run' ? '' : skipped.reason}` });
  });
});

const SKIPPED = HERE.kind === 'skip' ? ` (skipped: ${HERE.reason})` : '';
// The runner does not name skipped rows, and some of its reporters drop what a passing file logs, so the
// reason is written past them.
if (HERE.kind === 'skip') process.stderr.write(`the rows at a terminal are skipped: ${HERE.reason}\n`);

test(`a terminal can be had here, or its rows may be skipped${SKIPPED}`, () => {
  if (HERE.kind === 'fail') throw new Error(HERE.reason);
});

describe.skipIf(HERE.kind === 'skip')(`at a terminal${SKIPPED}`, () => {
  test('a good install by hand, with one backspace in the code; what is pasted after it does not reach the shell', () => {
    const code = `${A.fingerprint.slice(0, 10)}q${BACKSPACE}${A.fingerprint.slice(10)}`;
    const r = terminal([
      await_(Q_CODE),
      send(`${code}${CR}`),
      await_(Q_KEY),
      send(`${A.spki}${CR}`),
      // The list is written and said by now; the run still reads until a second passes with nothing.
      await_('ANSWER_KEY'),
      send(`echo pasted-after${CR}echo and-a-part`),
    ]);
    expect({ code: r.code, settings: r.settings, left: r.left }, r.out).toEqual({ code: 0, settings: 'same', left: '' });
    // What is typed is shown.
    expect(r.shown.slice(r.shown.indexOf(Q_CODE), r.shown.indexOf(Q_KEY))).toContain(A.fingerprint.slice(10));
    expect(written().map((e) => e.spki)).toEqual([A.spki]);
  });

  test('the code, Return, ^D, the key and Return in one paste put no key in', () => {
    const r = terminal([await_(Q_CODE), send(`${A.fingerprint}${CR}${END_OF_INPUT}${A.spki}${CR}`)]);
    stopped(r, 1, MANY_LINES);
  });

  test('a short code, Return, ^D twice, a command and Return in one paste run nothing', () => {
    const r = terminal([await_(Q_CODE), send(`short${CR}${END_OF_INPUT}${END_OF_INPUT}echo ran-in-the-shell${CR}`)]);
    stopped(r, 1, MANY_LINES);
  });

  test('the key pasted with the code, with no last line end', () => {
    const r = terminal([await_(Q_CODE), send(`${A.fingerprint}${CR}${A.spki}`)]);
    stopped(r, 1, MANY_LINES);
  });

  test('^D alone does not end the answer, and Return after it gives no code', () => {
    const r = terminal([
      await_(Q_CODE),
      send(END_OF_INPUT),
      // A run that took ^D for the end would have refused and said its code well within this.
      stillThere(4),
      send(CR),
      await_(NOT_A_CODE),
    ]);
    stopped(r, 1, NOT_A_CODE);
  });

  test('^C at the first question gives 130, and what was pasted after it does not reach the shell', () => {
    const r = terminal([await_(Q_CODE), send(`${INTERRUPT}echo pasted-after${CR}echo and-a-part`)]);
    stopped(r, 130);
  });

  test('^C at the second question gives 130, and what was pasted after it does not reach the shell', () => {
    const r = terminal([await_(Q_CODE), send(`${A.fingerprint}${CR}`), await_(Q_KEY), send(`abc${INTERRUPT}echo pasted-after${CR}`)]);
    stopped(r, 130);
  });

  test('^Z in a paste does not stop the program: it belongs to the answer', () => {
    const r = terminal([await_(Q_CODE), send(`${SUSPEND}${A.fingerprint}${CR}`)]);
    stopped(r, 1, NOT_A_CODE);
  });

  test('text typed before the first question is refused, and none of it reaches the shell', () => {
    // The terminal's echo of the line shows that it waits there, a second before the installer starts.
    const r = terminal([await_('ready-for-run'), send(`typed-early${CR}`), await_('typed-early')], 1);
    stopped(r, 1, MANY_LINES);
    expect(r.shown).not.toContain(Q_CODE);
  });

  test('a refusal after both answers gives the terminal back as it was', () => {
    const r = terminal([await_(Q_CODE), send(`${A.fingerprint}${CR}`), await_(Q_KEY), send(`${B.spki}${CR}`)]);
    stopped(r, 1, NOT_THE_KEY);
    expect(readdirSync(join(prefix, 'Library'))).toEqual([]);
  });

  test('--end with text pasted after it leaves nothing for the shell', () => {
    folders(prefix, 'Library/Wideawake/shop');
    writeFileSync(file, `[\n${JSON.stringify({ fingerprint: A.fingerprint, spki: A.spki, from: '2026-01-01', until: null })}\n]\n`);
    chmodSync(file, 0o644);
    const r = terminal([await_('no key is in force'), send(`echo pasted-after${CR}echo and-a-part`)], 0, { end: true });
    expect({ code: r.code, settings: r.settings, left: r.left }, r.out).toEqual({ code: 0, settings: 'same', left: '' });
    expect(written()[0]!.until).not.toBeNull();
  });

  test('from a terminal set to -icrnl and -ixon, Return still ends an answer and those settings come back', () => {
    const r = terminal([await_(Q_CODE), send(`${A.fingerprint}${CR}`), await_(Q_KEY), send(`${A.spki}${CR}`)], 0, { start: '-icrnl -ixon' });
    expect({ code: r.code, settings: r.settings, left: r.left }, r.out).toEqual({ code: 0, settings: 'same', left: '' });
    expect(written().map((e) => e.spki)).toEqual([A.spki]);
  });

  test('a paste with ESC in it puts no ESC on the screen', () => {
    const r = terminal([await_(Q_CODE), send(`${ESCAPE}[31mred${ESCAPE}]0;title${BELL}${CR}`)]);
    stopped(r, 1, NOT_A_CODE);
    expect(r.shown).toContain('[31mred');
    expect(r.out).not.toContain(ESCAPE);
    expect(r.out).not.toContain(BELL);
  });

  test('SIGTERM while the last read runs still gives the settings back', () => {
    const r = terminal([
      'expect -re {pid=([0-9]+)\\r} {set pid $expect_out(1,string)} timeout {puts TIMEOUT; exit 99} eof {puts ENDED-EARLY; exit 98}',
      await_(Q_CODE),
      send(`short${CR}`),
      // Something comes every 300 ms, so the refused run is still reading when the signal is sent. A run that
      // had ended by then would make kill fail, and the row with it.
      `for {set i 0} {$i < 8} {incr i} {after 300; ${send('x')}}`,
      'exec /bin/kill -TERM $pid',
      // Sent after the signal: the way out reads it too.
      'after 200',
      send(`echo after-the-signal${CR}`),
    ]);
    stopped(r, 143);
  });
});

// The guard's installer (guard-install), which takes a private key at a hidden prompt as root. Only its dry run
// under a made-up folder is started here. The key is made up, of the size of a real one, and says so in every line.
// In parts, so that no check takes the made-up key for a real one.
const KEY_LINE = (word: string) => ['-----', word, ' RSA PRIVATE KEY-----'].join('');
const GUARD_KEY = `${KEY_LINE('BEGIN')}\n${Array.from({ length: 49 }, (_, i) => `MADEUP${String(i).padStart(2, '0')}`.repeat(8)).join('\n')}\n${KEY_LINE('END')}\n`;
const GUARD_MAIN = 'a'.repeat(40);
const GUARD_DOWNLOAD = '/Users/owner/Downloads/made-up-app.pem';
const RAN = 'echo ran-in-the-shell';
const HELD = 'held-in-a-step';
const TWICE = `${END_OF_INPUT}${END_OF_INPUT}`;
// What a terminal sends for a pasted text: Return for every line end.
const pasted = (text: string) => text.replaceAll('\n', CR);

/**
 * The guard's code staged under a made-up prefix, with a made-up repository, node and download in it. With seconds to
 * hold, the staged copy makes its first folder, at the start of step 3, only after them, and says HELD before; or it
 * waits so at the start of the other step that is named.
 */
function guardBox(hold = 0, step = 3): { install: string[]; recover: string[] } {
  const root = temp();
  const top = join(import.meta.dirname, '..', '..');
  const stage = folders(root, 'private/var/db/wideawake-guard-stage/c0ffee');
  const names = [...readdirSync(join(top, 'guard')).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts') && n !== 'test-tmp.ts').map((n) => `guard/${n}`), 'guard/guard.plist', 'mac/install/guard-install'].sort();
  for (const n of names) {
    const to = join(folders(stage, join(n, '..')), n.split('/').at(-1)!);
    copyFileSync(join(top, n), to);
    chmodSync(to, n.endsWith('guard-install') ? 0o755 : 0o644);
  }
  if (hold > 0 && step !== 3) {
    const installer = join(stage, 'mac/install/guard-install');
    const parts = readFileSync(installer, 'utf8').split(new RegExp(`^(step ${step} .*\\n)`, 'm'));
    expect(parts).toHaveLength(3);
    writeFileSync(installer, `${parts[0]}${parts[1]}print ${HELD}; /bin/sleep ${hold}\n${parts[2]}`);
  } else if (hold > 0) {
    const [slow, installer] = [join(root, 'slow-mkdir'), join(stage, 'mac/install/guard-install')];
    writeFileSync(slow, `#!/bin/sh\nif [ ! -e "$0-done" ]; then : > "$0-done"; echo ${HELD}; /bin/sleep ${hold}; fi\nexec /bin/mkdir "$@"\n`, { mode: 0o755 });
    const parts = readFileSync(installer, 'utf8').split(' MKDIR=/bin/mkdir ');
    expect(parts).toHaveLength(2);
    writeFileSync(installer, parts.join(` MKDIR=${slow} `));
  }
  const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
  const manifest = sha(names.map((n) => `${n} ${sha(readFileSync(join(stage, n)))}\n`).join(''));
  const git = folders(root, 'Users/owner/Projects/shop/.git');
  folders(git, 'refs/heads');
  writeFileSync(join(git, 'config'), '[core]\n\tbare = false\n');
  writeFileSync(join(folders(root, 'Users/owner/Downloads'), 'made-up-app.pem'), GUARD_KEY);
  writeFileSync(join(folders(root, 'opt/homebrew/bin'), 'node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
  symlinkSync(folders(root, 'Library/Developer/CommandLineTools'), join(root, 'private/var/db/xcode_select_link'));
  const inputs = folders(stage, 'inputs');
  for (const n of ['check-runner', 'dashboard-keys.pem']) writeFileSync(join(inputs, n), 'made up\n', { mode: 0o644 });
  const both = [join(stage, 'mac/install/guard-install'), '--dry-run', '--prefix', root, '--project', 'shop', '--session-user', 'owner', '--node', '/opt/homebrew/bin/node', '--expect', manifest];
  return {
    install: [...both, '--session-group', 'staff', '--repo', '/Users/owner/Projects/shop', '--inbox-root', '/Users/owner/Shared/guard', '--target-url', 'https://example.test/acme/shop.git', '--app-id', '12345', '--installation-id', '67890',
      '--check-runner', join(inputs, 'check-runner'), '--dashboard-keys', join(inputs, 'dashboard-keys.pem')],
    recover: [...both, '--recover'],
  };
}
/** The installer closes some folders (555): they are opened so that the clean-up can take them away. */
function open(dir: string): void {
  chmodSync(dir, 0o755);
  for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) open(join(dir, e.name));
}
/** A dry run from a pipe: with these answers a whole install, which a row on a recovery begins with. */
function guardFromPipe(command: string[], input = `yes\n${GUARD_DOWNLOAD}\n${GUARD_KEY}${GUARD_MAIN}\n`) {
  return spawnSync(command[0]!, command.slice(1), { encoding: 'utf8', input, timeout: 60_000, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: work, ...DEV_TOOLS } });
}

describe("the guard's installer", () => {
  const Q_YES = "Is the guard's exception line in the Mac's rules page? Type yes: ";
  const Q_PATH = 'Path of the downloaded App key file (what you type here is not shown): ';
  const Q_APP_KEY = 'App key (hidden; paste it whole, then press return): ';
  const Q_HASH = 'Type the hash of main you accept as line 0: ';
  const upToKey = [await_(Q_YES), send(`yes${CR}`), await_(Q_PATH), send(`${GUARD_DOWNLOAD}${CR}`), await_(Q_APP_KEY)];
  const upToHash = [...upToKey, send(pasted(GUARD_KEY)), await_(Q_HASH)];

  afterEach(() => {
    for (const d of made) if (existsSync(d)) open(d);
  });

  test('the made-up Mac of these rows takes a whole dry run, then a recovery, from a pipe', () => {
    const { install, recover } = guardBox(1);
    const r = guardFromPipe(install);
    expect({ status: r.status, err: r.stderr }, r.stdout).toEqual({ status: 0, err: '' });
    expect(r.stdout.indexOf(HELD)).toBeGreaterThan(r.stdout.indexOf('== step 3'));
    expect(r.stdout).toContain('== step 10');
    const again = guardFromPipe(recover, '\n7\nno\n');
    expect({ status: again.status, err: again.stderr }, again.stdout).toEqual({ status: 1, err: 'guard-install: refused: the new key is not pinned\n' });
  });

  /** The terminal is as it was, nothing is left for the shell, and nothing of the key was shown. */
  function clean(r: ReturnType<typeof terminal>, code: number): void {
    expect({ code: r.code, settings: r.settings, left: r.left }, r.out).toEqual({ code, settings: 'same', left: '' });
    expect(r.out).not.toMatch(/MADEUP|PRIVATE KEY/);
  }

  describe.skipIf(HERE.kind === 'skip')(`at a terminal${SKIPPED}`, () => {
    test('a good run by hand, with one backspace in the path; what is pasted while the last step works does not reach the shell', () => {
      const r = terminal([
        await_(Q_YES),
        send(`yes${CR}`),
        await_(Q_PATH),
        send(`${GUARD_DOWNLOAD.replace('made', `madx${BACKSPACE}e`)}${CR}`),
        await_(Q_APP_KEY),
        send(pasted(GUARD_KEY)),
        await_(Q_HASH),
        send(`${GUARD_MAIN}${CR}`),
        await_('== step 10'),
        send(`echo pasted-after${CR}echo and-a-part`),
      ], 0, { command: guardBox().install });
      clean(r, 0);
      expect(r.shown).toContain(`${Q_YES}yes\n`);
      expect(r.shown).toContain(`${Q_HASH}${GUARD_MAIN}\n`);
      expect(r.shown).not.toContain('Downloads');
      expect(r.shown).not.toContain('try again');
    });

    test('the key with ^D twice and a command in the middle: refused, and nothing of it runs', () => {
      const half = GUARD_KEY.length / 2;
      const r = terminal([...upToKey, send(pasted(`${GUARD_KEY.slice(0, half)}${TWICE}${RAN}\n${GUARD_KEY.slice(half)}`))], 0, { command: guardBox().install });
      clean(r, 1);
      expect(r.shown).toContain('the pasted key does not match the downloaded file; nothing was done');
      expect(r.out).not.toMatch(/ran-in-the-shell|== step 2/);
    });

    test('^D twice and a command after the END line are dropped before step 2; a paste with line feeds is taken too', () => {
      const r = terminal([...upToKey, send(`${GUARD_KEY}${TWICE}${RAN}${CR}echo and-a-part`), await_(Q_HASH), send(`${GUARD_MAIN}${CR}`)], 0, { command: guardBox().install });
      clean(r, 0);
      expect(r.out).not.toMatch(/ran-in-the-shell|and-a-part|try again/);
    });

    test('^D twice and a command at the path, then the whole key there', () => {
      const r = terminal([await_(Q_YES), send(`yes${CR}`), await_(Q_PATH), send(`${TWICE}${RAN}${CR}${pasted(GUARD_KEY)}${TWICE}${RAN}${CR}`)], 0, { command: guardBox().install });
      clean(r, 1);
      expect(r.shown).toContain('refused: too many tries');
      expect(r.out).not.toMatch(/ran-in-the-shell|== step 2/);
    });

    test('^D twice and a command after the hash of line 0', () => {
      const r = terminal([...upToHash, send(`${GUARD_MAIN}${CR}${TWICE}${RAN}${CR}`)], 0, { command: guardBox().install });
      clean(r, 0);
      expect(r.out).not.toContain('ran-in-the-shell');
    });

    test('^C in the key gives 130 and no undo list, and the rest of the paste does not reach the shell', () => {
      const r = terminal([...upToKey, send(`${pasted(GUARD_KEY.slice(0, 500))}${INTERRUPT}${pasted(GUARD_KEY.slice(500))}${RAN}${CR}`)], 0, { command: guardBox().install });
      clean(r, 130);
      expect(r.shown).toContain('guard-install: interrupted');
      expect(r.out).not.toMatch(/ran-in-the-shell|undo:/);
    });

    test('^C at the hash of line 0 gives 130 and the undo list', () => {
      const r = terminal([...upToHash, send(`aaa${INTERRUPT}${RAN}${CR}`)], 0, { command: guardBox().install });
      clean(r, 130);
      expect(r.shown).toContain('guard-install: interrupted');
      expect(r.shown.match(/^undo: the install stopped part way/gm)).toHaveLength(1);
      expect(r.out).not.toContain('ran-in-the-shell');
    });

    test('SIGTERM while the key is asked says so and gives the settings back', () => {
      const r = terminal([
        'expect -re {pid=([0-9]+)\\r} {set pid $expect_out(1,string)} timeout {puts TIMEOUT; exit 99} eof {puts ENDED-EARLY; exit 98}',
        ...upToKey,
        send(pasted(GUARD_KEY.slice(0, 500))),
        'exec /bin/kill -TERM $pid',
        'after 200',
        send(pasted(`${GUARD_KEY.slice(500)}${RAN}\n`)),
      ], 0, { command: guardBox().install });
      clean(r, 143);
      expect(r.shown).toContain('guard-install: terminated');
      expect(r.out).not.toContain('ran-in-the-shell');
    });

    test('a recovery: ^D twice and a command after the floor and after the yes', () => {
      const { install, recover } = guardBox();
      expect(guardFromPipe(install).status).toBe(0);
      const r = terminal([
        await_("press return for GitHub's guard/ledger as it stands: "),
        send(CR),
        await_('read in your admin account: '),
        send(`7${CR}${TWICE}${RAN}${CR}`),
        await_('Type yes: '),
        send(`no${CR}${TWICE}${RAN}${CR}`),
      ], 0, { command: recover });
      clean(r, 1);
      expect(r.shown).toContain('refused: the new key is not pinned');
      expect(r.shown).toContain('undo: the recovery stopped part way');
      expect(r.out).not.toContain('ran-in-the-shell');
    });

    test('the key pasted again while a step works is not shown and does not answer the question of the hash', () => {
      // Under a thousand characters: a terminal in line mode takes no more until they are read, and this side would wait for it.
      const again = pasted(GUARD_KEY.slice(0, 900));
      const r = terminal([...upToKey, send(pasted(GUARD_KEY)), await_('== step 2'), await_(HELD), send(again), await_(Q_HASH), send(`${GUARD_MAIN}${CR}`)], 0, { command: guardBox(3).install });
      clean(r, 0);
      expect(r.out).not.toContain('try again');
    });

    test('^S while a step works does nothing: the run goes on to the question of the hash, and ^C ends it there', () => {
      const r = terminal([...upToKey, send(pasted(GUARD_KEY)), await_('== step 2'), await_(HELD), send(STOP_OUTPUT), await_(Q_HASH), send(INTERRUPT)], 0, { command: guardBox(3).install });
      clean(r, 130);
    });

    test('^D twice, a command and Return while the last step works do not reach the shell', () => {
      const r = terminal([...upToHash, send(`${GUARD_MAIN}${CR}`), await_('== step 10'), send(`${TWICE}${RAN}${CR}`)], 0, { command: guardBox().install });
      clean(r, 0);
      expect(r.out).not.toContain('ran-in-the-shell');
    });

    test('a recovery: yes pasted at its first step does not pin the new key, the question still waits', () => {
      const { install, recover } = guardBox();
      expect(guardFromPipe(install).status).toBe(0);
      const r = terminal([
        await_("press return for GitHub's guard/ledger as it stands: "),
        send(CR),
        await_('read in your admin account: '),
        send(`7${CR}`),
        await_('== recover step 1'),
        send(`yes${CR}`),
        await_('Type yes: '),
        stillThere(4),
        send(`no${CR}`),
      ], 0, { command: recover });
      clean(r, 1);
      expect(r.shown).toContain('refused: the new key is not pinned');
    });

    test('^C in the middle of a step gives 130 and one undo list', () => {
      const r = terminal([...upToKey, send(pasted(GUARD_KEY)), await_(HELD), send(INTERRUPT)], 0, { command: guardBox(10).install });
      clean(r, 130);
      expect(r.shown.match(/^undo: the install stopped part way/gm)).toHaveLength(1);
      expect(r.shown).toContain('guard-install: interrupted');
      expect(r.shown).not.toMatch(/failed unexpectedly|== step 4/);
    });

    test('an output that closes in a step gives 141, says nothing of it, and the terminal is as before', () => {
      // Only whole lines come through here, so the first question is waited out, not waited for.
      const through = ['/bin/bash', '-c', 'set -o pipefail; "$@" | /usr/bin/sed "/^== step 3/q"', 'bash'];
      const r = terminal([
        await_('== step 1'),
        'after 5000',
        send(`yes${CR}`),
        await_('the daemon will run node at'),
        'after 1000',
        send(`${GUARD_DOWNLOAD}${CR}`),
        await_('found that file'),
        send(pasted(GUARD_KEY)),
        await_('== step 3'),
        send(`${RAN}${CR}`),
      ], 0, { command: [...through, ...guardBox().install] });
      clean(r, 141);
      expect(r.out).not.toMatch(/ran-in-the-shell|[Bb]roken pipe|guard-install: /);
    });

    test('only the standard output closes in a step: the undo list, and where it is kept, are on the terminal', () => {
      // As in the row before: only whole lines come through here.
      const through = ['/bin/bash', '-c', 'set -o pipefail; "$@" | /usr/bin/sed "/^== step 3/q"', 'bash'];
      const { install } = guardBox();
      const r = terminal([
        await_('== step 1'),
        'after 5000',
        send(`yes${CR}`),
        await_('the daemon will run node at'),
        'after 1000',
        send(`${GUARD_DOWNLOAD}${CR}`),
        await_('found that file'),
        send(pasted(GUARD_KEY)),
        await_('== step 3'),
      ], 0, { command: [...through, ...install] });
      clean(r, 141);
      expect(r.shown.match(/^undo: the install stopped part way/gm)).toHaveLength(1);
      const file = /^this list is also in (\/.*\/undo-[0-9]{10}\.txt)$/m.exec(r.shown)?.[1];
      expect(file, r.shown).toBeDefined();
      expect(readFileSync(file!, 'utf8')).toContain('undo: the install stopped part way');
    });

    test('^C in step 7, ^S at once, and ^Q three seconds later: the undo list is whole, stands there once, and the settings are as before', () => {
      const r = terminal([...upToKey, send(pasted(GUARD_KEY)), await_('== step 7'), await_(HELD), send(INTERRUPT), send(STOP_OUTPUT), 'after 3000', send(START_OUTPUT)], 0, { command: guardBox(10, 7).install });
      clean(r, 130);
      const list = /^undo: the install stopped part way[^\n]*\n(?:undo[^\n]*\n)+(?=this list is also in (\/.*\/undo-[0-9]{10}\.txt)$)/gm;
      const found = [...r.shown.matchAll(list)];
      expect(found, r.shown).toHaveLength(1);
      expect(r.shown.match(/stopped part way/g)).toHaveLength(1);
      expect(found[0]![0]).toBe(readFileSync(found[0]![1]!, 'utf8'));
      expect(found[0]![0]).toContain('make a new App key at GitHub');
    });
  });
});
