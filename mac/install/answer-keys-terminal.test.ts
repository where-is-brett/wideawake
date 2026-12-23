import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach } from 'vitest';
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

/** One run in a terminal. Gives what the terminal showed, the code, the settings and what was left. */
function terminal(steps: string[], hold = 0, o: { start?: string; end?: boolean } = {}) {
  const script = join(work, 'steps.exp');
  const driver = join(work, 'driver.sh');
  writeFileSync(script, `${[...TCL, ...steps, TAIL].join('\n')}\n`);
  writeFileSync(driver, `${DRIVER.join('\n')}\n`);
  const installer = join(prefix, 'dist', 'mac', 'install', 'answer-keys-install');
  const args = [driver, installer, '--as-is', '--prefix', prefix, '--project', 'shop', '--zone', 'Pacific/Auckland', '--sessions-user', 'daemon', ...(o.end ? ['--end'] : [])];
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
