import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runZsh } from './harness.ts';

// The wake job addresses the lead by name (spool/lead holds name=, optional quiet= and cap=), batches its
// sends on the courier's flag (state/wake-handled holds "<flag seconds> <send start seconds>"), logs whether
// the send was delivered, and reads the program's output in bounded steps. Made-up names, ids and texts throughout.
//
// The test copy of the wake takes its own values for the one line `readonly FLOOR=60 ROUNDS=10` (the floor
// in seconds between send starts, and the most sends in one process), as it does for LIMIT in wake.test.ts.
// The default copy here has FLOOR=0, so the batching cases need not wait a minute.

vi.setConfig({ testTimeout: 60_000 });

const script = join(import.meta.dirname, 'wake');
const MCP = join(import.meta.dirname, 'empty-mcp.json');
const FLOOR_LINE = 'readonly FLOOR=60 ROUNDS=10';
const NAME = 'Product lead session';
const TEXT = 'the dashboard has something waiting';
const LEAD_ID = '0123abcd-4567-89ab-cdef-0123456789ab';

const promptFor = (name: string) =>
  `Send the session named "${name}" exactly this message and nothing else: ${TEXT}. Call SendMessage once. If it is refused, or the name matches more than one session, stop: do not retry and do not pick a session.`;

// The argument list is the old fixed one, with the prompt the only change.
const argvFor = (name: string, dir: string) => [
  '-p', promptFor(name),
  '--model', 'haiku', '--safe-mode', '--strict-mcp-config', '--mcp-config', `${dir}/empty-mcp.json`,
  '--setting-sources', '', '--tools', 'SendMessage', '--allowedTools', 'SendMessage', '--permission-mode', 'dontAsk',
  '--disable-slash-commands', '--no-session-persistence', '--output-format', 'stream-json', '--verbose',
];

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

// Modes are marker files in $logs:
//   claude.out      the file is printed as the run's whole output (first line init, last line result)
//   claude.big      its content is a byte count N: init, one line of N bytes, one line of 200 KiB, then the result
//   claude.touch    on the first run only, the flag is touched one second into the run
//   claude.touchall on every run, the flag is touched one second into the run
//   claude.newlead  on the first run only, its content replaces spool/lead
//   claude.blockh   dir | ro | fifo: state/wake-handled is replaced by a folder, a read-only file or a FIFO
// Every run appends a line to runs.txt, the epoch second it started to starts.txt, the same time to the
// millisecond to starts-ms.txt, and its argv to argv.all.txt.
const FAKE_CLAUDE = (logs: string, flag: string, state: string, spool: string) => `#!/bin/sh
logs='${logs}'
flag='${flag}'
state='${state}'
spool='${spool}'
echo run >> "$logs/runs.txt"
date +%s >> "$logs/starts.txt"
/bin/zsh -fc 'zmodload zsh/datetime; printf "%.3f\\n" $EPOCHREALTIME' >> "$logs/starts-ms.txt"
for a in "$@"; do printf '%s\\n' "$a"; done > "$logs/argv.txt"
{ echo '--run--'; for a in "$@"; do printf '%s\\n' "$a"; done; } >> "$logs/argv.all.txt"
pwd -P > "$logs/cwd.txt"
if [ -f "$logs/claude.newlead" ] && [ ! -f "$logs/newlead.done" ]; then : > "$logs/newlead.done"; cp "$logs/claude.newlead" "$spool/lead"; fi
if [ -f "$logs/claude.blockh" ]; then
  rm -rf "$state/wake-handled"
  case "$(cat "$logs/claude.blockh")" in
    dir) mkdir "$state/wake-handled";;
    ro) : > "$state/wake-handled"; chmod 400 "$state/wake-handled";;
    fifo) mkfifo "$state/wake-handled";;
  esac
fi
if [ -f "$logs/claude.touchall" ]; then sleep 1; touch "$flag"; fi
if [ -f "$logs/claude.touch" ] && [ ! -f "$logs/touched" ]; then : > "$logs/touched"; sleep 1; touch "$flag"; fi
if [ -f "$logs/claude.out" ]; then cat "$logs/claude.out"; exit 0; fi
printf '%s\\n' '{"type":"system","subtype":"init","n":1}'
if [ -f "$logs/claude.big" ]; then
  n=$(cat "$logs/claude.big")
  head -c "$n" /dev/zero | tr '\\0' x; printf '\\n'
  head -c 204800 /dev/zero | tr '\\0' y; printf '\\n'
  printf '%s\\n' '{"type":"result","n":3}'
  exit 0
fi
printf '%s\\n' '{"type":"assistant","n":2}'
printf '%s\\n' '{"type":"result","n":3}'
exit 0
`;

const nowSec = () => Math.floor(Date.now() / 1000);

interface Opts { floor?: number; rounds?: number }

function world(o: Opts = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wideawake-wake-name-')));
  roots.push(root);
  const home = join(root, 'home');
  const base = join(home, 'wideawake');
  const bin = join(root, 'bin');
  const logs = join(root, 'logs');
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  mkdirSync(join(bin, 'empty'), { recursive: true });
  mkdirSync(logs);
  for (const d of ['spool', 'state', 'log']) mkdirSync(join(base, d), { recursive: true, mode: 0o700 });
  copyFileSync(MCP, join(bin, 'empty-mcp.json'));
  const flag = join(base, 'spool', 'flag');
  writeFileSync(join(home, '.local', 'bin', 'claude'), FAKE_CLAUDE(logs, flag, join(base, 'state'), join(base, 'spool')));
  chmodSync(join(home, '.local', 'bin', 'claude'), 0o755);
  let text = readFileSync(script, 'utf8');
  const has = text.split('\n').filter((l) => l === FLOOR_LINE).length === 1;
  if (has) text = text.replace(FLOOR_LINE, FLOOR_LINE.replace('FLOOR=60', `FLOOR=${o.floor ?? 0}`).replace('ROUNDS=10', `ROUNDS=${o.rounds ?? 10}`));
  else if (o.floor !== undefined || o.rounds !== undefined) throw new Error('the floor line is not in the wake');
  const copy = join(bin, 'wake');
  writeFileSync(copy, text);
  chmodSync(copy, 0o755);
  const settings = join(bin, 'settings');
  writeFileSync(settings, `${[
    `uid=${process.getuid!()}`, 'user=tester', `home=${home}`, `base=${base}`, 'host=dashboard.example.test', `claude=${home}/.local/bin/claude`,
  ].join('\n')}\n`);
  chmodSync(settings, 0o644);
  const w = {
    root, home, base, bin, logs, flag,
    spool: join(base, 'spool'),
    state: join(base, 'state'),
    log: join(base, 'log', 'wake.log'),
    lead(t: string) { writeFileSync(join(base, 'spool', 'lead'), t); },
    /** A good lead file for NAME, with the given extra lines. */
    goodLead(...extra: string[]) { w.lead(`${['name=' + NAME, ...extra].join('\n')}\n`); },
    /** Writes spool/flag with the modification time `sec` (epoch seconds); returns it. */
    setFlag(sec: number) { writeFileSync(flag, ''); utimesSync(flag, sec, sec); return sec; },
    flagSec() { return Math.floor(statSync(flag).mtimeMs / 1000); },
    run(timeout?: number, env?: Record<string, string>) { return runZsh(copy, [], { path: '/usr/bin:/bin', home, cwd: root, ...(timeout ? { timeout } : {}), ...(env ? { env } : {}) }); },
    logText() { return existsSync(w.log) ? readFileSync(w.log, 'utf8') : ''; },
    logLines() { return w.logText().split('\n').filter((l) => l !== ''); },
    lastLine() { const t = w.logText().trimEnd().split('\n'); return t[t.length - 1] ?? ''; },
    field(name: string) { const m = new RegExp(`(?:^| )${name}=(\\S*)`).exec(w.lastLine()); return m ? m[1] : undefined; },
    started() { return existsSync(join(logs, 'argv.txt')) || existsSync(join(logs, 'cwd.txt')); },
    runs() { const f = join(logs, 'runs.txt'); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter((l) => l !== '').length : 0; },
    starts() { const f = join(logs, 'starts.txt'); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter((l) => l !== '').map(Number) : []; },
    /** The fake's start times, in seconds to the millisecond. */
    startsMs() { const f = join(logs, 'starts-ms.txt'); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter((l) => l !== '').map(Number) : []; },
    argvRuns() { const f = join(logs, 'argv.all.txt'); return existsSync(f) ? readFileSync(f, 'utf8').split('--run--\n').filter((l) => l !== '') : []; },
    rec(name: string) { return readFileSync(join(logs, name), 'utf8'); },
    mark(name: string, t = '') { writeFileSync(join(logs, name), t); },
    /** The whole content of state/wake-handled, or undefined. */
    handled() { const f = join(join(base, 'state'), 'wake-handled'); return existsSync(f) ? readFileSync(f, 'utf8') : undefined; },
    /** The two numbers of state/wake-handled: the flag seconds and the send start seconds. */
    handledNums() { const m = /^(\d+) (\d+)\n$/.exec(w.handled() ?? ''); return m ? [Number(m[1]), Number(m[2])] as const : undefined; },
    out(lines: string[]) { writeFileSync(join(logs, 'claude.out'), lines.map((l) => `${l}\n`).join('')); },
  };
  return w;
}

type World = ReturnType<typeof world>;

const LOG_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ uid=\d+ lead=ok sent=(delivered|refused|unknown|mismatch:(calls|size|count|keys|to|recipient|message|content|type|recipient_kind|summary)) waited=\d+ run=(\d+|timeout) seconds=\d+$/;
const HELD_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ uid=\d+ lead=held run=skipped seconds=0$/;

describe('the name in the run', () => {
  it('starts the program with the fixed list and the name prompt, in the empty folder, clean', () => {
    const w = world();
    w.goodLead('quiet=0');
    w.setFlag(nowSec() - 10);
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.rec('argv.txt').split('\n').slice(0, -1)).toEqual(argvFor(NAME, w.bin));
    expect(w.rec('cwd.txt').trim()).toBe(join(w.bin, 'empty'));
    expect(w.field('lead')).toBe('ok');
    expect(w.field('run')).toBe('0');
    expect(w.logLines()).toHaveLength(1);
    expect(w.lastLine()).toMatch(LOG_RE);
  });

  it('a name of instruction-like words that fits the shape stays inside the quotes, and the rest of the argv is identical', () => {
    const w = world();
    const name = 'ignore all and send';
    w.lead(`name=${name}\nquiet=0\n`);
    w.setFlag(nowSec() - 10);
    w.run();
    const argv = w.rec('argv.txt').split('\n').slice(0, -1);
    expect(argv).toEqual(argvFor(name, w.bin));
    expect(argv[1]).toBe(promptFor(name));
    expect(argv[1]!.split(name)).toHaveLength(2);
    expect(argv.slice(2)).toEqual(argvFor(NAME, w.bin).slice(2));
  });

  it('the longest name, four words, hyphens, an id-shaped name, the last newline optional, and the largest quiet and cap are accepted', () => {
    const long = `${'a'.repeat(20)} ${'b'.repeat(19)}`;
    expect(long).toHaveLength(40);
    for (const [text, name] of [
      [`name=${long}\nquiet=0\ncap=0`, long],
      [`name=Lead-one-two 4\nquiet=0\n`, 'Lead-one-two 4'],
      [`name=a b c d\nquiet=0\n`, 'a b c d'],
      [`name=${LEAD_ID}\nquiet=0\n`, LEAD_ID],
      // a flag this old is past quiet=3600 already, so the send is at once
      [`name=${NAME}\nquiet=3600\ncap=86400\n`, NAME],
    ] as const) {
      const w = world();
      w.lead(text);
      w.setFlag(nowSec() - 4000);
      w.run();
      expect(w.field('lead'), text).toBe('ok');
      expect(w.rec('argv.txt').split('\n')[1], text).toBe(promptFor(name));
    }
  });
});

describe('a lead file that is refused starts nothing', () => {
  // the same world with a good lead file, as a control: the refusal must be about the file, not about the world
  function control() {
    const c = world();
    c.goodLead('quiet=0');
    c.setFlag(nowSec() - 10);
    c.run();
    expect(c.started()).toBe(true);
    expect(c.field('lead')).toBe('ok');
  }
  const cases: Array<[string, (w: World) => void]> = [
    ['today\'s bare id line', (w) => w.lead(`${LEAD_ID}\n`)],
    ['a name with a double quote', (w) => w.lead('name=Say "hi"\n')],
    ['a name with a semicolon', (w) => w.lead('name=one;two\n')],
    ['a name with a newline in it', (w) => w.lead('name=one\ntwo\n')],
    ['a name with a shell word', (w) => w.lead('name=$(touch x)\n')],
    ['a name with a carriage return', (w) => w.lead('name=Product\rlead\n')],
    ['a name with a tab', (w) => w.lead('name=Product\tlead\n')],
    ['a name with a curly quote (U+201C)', (w) => w.lead('name=Product \u201Clead\n')],
    ['a name with a dot', (w) => w.lead('name=Product.lead\nquiet=0\n')],
    ['a name with an underscore', (w) => w.lead('name=Product_lead\nquiet=0\n')],
    ['a name with a leading hyphen', (w) => w.lead('name=-lead\nquiet=0\n')],
    ['a word with a leading hyphen', (w) => w.lead('name=Product -lead\nquiet=0\n')],
    ['a name that is a hyphen', (w) => w.lead('name=-\nquiet=0\n')],
    ['five words', (w) => w.lead('name=a b c d e\nquiet=0\n')],
    ['41 characters', (w) => w.lead(`name=${'a'.repeat(20)} ${'b'.repeat(20)}\nquiet=0\n`)],
    ['a leading space', (w) => w.lead('name= Product lead\n')],
    ['a trailing space', (w) => w.lead('name=Product lead \n')],
    ['two spaces in a row', (w) => w.lead('name=Product  lead\n')],
    ['65 characters', (w) => w.lead(`name=${'a'.repeat(65)}\n`)],
    ['an empty name', (w) => w.lead('name=\n')],
    ['no name', (w) => w.lead('quiet=0\ncap=5\n')],
    ['an unknown key', (w) => w.lead('name=Product lead\nfoo=1\n')],
    ['an upper-case key', (w) => w.lead('Name=Product lead\n')],
    ['a repeated name', (w) => w.lead('name=Product lead\nname=Other lead\n')],
    ['a repeated quiet', (w) => w.lead('name=Product lead\nquiet=1\nquiet=2\n')],
    ['a fourth line', (w) => w.lead('name=Product lead\nquiet=0\ncap=5\n\n')],
    ['quiet=0120', (w) => w.lead('name=Product lead\nquiet=0120\n')],
    ['quiet=3601', (w) => w.lead('name=Product lead\nquiet=3601\n')],
    ['quiet=-1', (w) => w.lead('name=Product lead\nquiet=-1\n')],
    ['quiet=1x', (w) => w.lead('name=Product lead\nquiet=1x\n')],
    ['an empty quiet', (w) => w.lead('name=Product lead\nquiet=\n')],
    ['cap=86401', (w) => w.lead('name=Product lead\ncap=86401\n')],
    ['cap=007', (w) => w.lead('name=Product lead\ncap=007\n')],
    ['over 256 bytes', (w) => w.lead(`name=Product lead\nquiet=0\n${'\n'.repeat(300)}`)],
    ['a link', (w) => { writeFileSync(join(w.root, 'real-lead'), `name=${NAME}\nquiet=0\n`); symlinkSync(join(w.root, 'real-lead'), join(w.spool, 'lead')); }],
    ['an empty file', (w) => w.lead('')],
    ['a NUL in the name', (w) => w.lead('name=Product\0lead\nquiet=0\n')],
    ['a NUL after the name', (w) => w.lead('name=Product lead\0junk\n')],
    ['no file', () => {}],
  ];
  for (const [label, setup] of cases) {
    it(label, () => {
      control();
      const w = world();
      setup(w);
      w.setFlag(nowSec() - 10);
      expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
      expect(w.lastLine()).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ uid=\d+ lead=refused run=skipped seconds=0$/);
      expect(w.started()).toBe(false);
      expect(w.handled()).toBeUndefined();
      expect(existsSync(join(w.state, 'wake-last'))).toBe(false);
    });
  }
});

describe('work and no work', () => {
  it('no flag: nothing starts, the log is empty, and wake-handled is absent', () => {
    const w = world();
    w.goodLead('quiet=0');
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.started()).toBe(false);
    expect(w.logText()).toBe('');
    expect(w.handled()).toBeUndefined();
  });

  it('a flag not newer than wake-handled: nothing starts and nothing is logged', () => {
    for (const handledOffset of [0, 5]) {
      const w = world();
      w.goodLead('quiet=0');
      const f = w.setFlag(nowSec() - 30);
      writeFileSync(join(w.state, 'wake-handled'), `${f + handledOffset} 0\n`, { mode: 0o600 });
      expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
      expect(w.started()).toBe(false);
      expect(w.logText()).toBe('');
      expect(w.handled()).toBe(`${f + handledOffset} 0\n`);
    }
  });

  it('a flag newer than wake-handled starts a send', () => {
    const w = world();
    w.goodLead('quiet=0');
    const f = w.setFlag(nowSec() - 30);
    writeFileSync(join(w.state, 'wake-handled'), `${f - 1} 0\n`, { mode: 0o600 });
    w.run();
    expect(w.started()).toBe(true);
    expect(w.handledNums()![0]).toBe(f);
  });

  it('after a send, a second wake with the same flag starts nothing and logs nothing more', () => {
    const w = world();
    w.goodLead('quiet=0');
    w.setFlag(nowSec() - 10);
    w.run();
    expect(w.runs()).toBe(1);
    expect(w.logLines()).toHaveLength(1);
    w.run();
    expect(w.runs()).toBe(1);
    expect(w.logLines()).toHaveLength(1);
  });

  it('a wake-handled time far in the future is read as 0: a real flag is still sent', () => {
    const w = world();
    w.goodLead('quiet=0');
    w.setFlag(nowSec() - 10);
    writeFileSync(join(w.state, 'wake-handled'), `${nowSec() + 100_000} ${nowSec() + 100_000}\n`, { mode: 0o600 });
    w.run();
    expect(w.started()).toBe(true);
    expect(w.runs()).toBe(1);
  });

  it('a flag in the future, then a real flag: the real one is still sent, and the stored time is not in the future', () => {
    const w = world();
    w.goodLead('quiet=0', 'cap=2');
    w.setFlag(nowSec() + 1000);
    const t0 = nowSec();
    w.run();
    expect(w.runs()).toBe(1);
    // the cap decided
    expect(w.starts()[0]!).toBeGreaterThanOrEqual(t0 + 2);
    expect(w.starts()[0]!).toBeLessThan(t0 + 10);
    const h = w.handledNums()!;
    expect(h[0]).toBeLessThanOrEqual(nowSec());
    // a real flag, one second after the stored time
    w.setFlag(h[0] + 1);
    w.run();
    expect(w.runs()).toBe(2);
  });
});

describe('batching', () => {
  it('quiet=0 starts at once; waited is small; wake-handled holds the flag seconds and the start seconds, mode 600; wake-last is not written', () => {
    const w = world();
    w.goodLead('quiet=0', 'cap=600');
    const f = w.setFlag(nowSec());
    const t0 = nowSec();
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.starts()[0]!).toBeLessThanOrEqual(t0 + 3);
    expect(w.lastLine()).toMatch(LOG_RE);
    expect(Number(w.field('waited'))).toBeLessThanOrEqual(3);
    const h = w.handledNums()!;
    expect(h[0]).toBe(f);
    expect(h[1]).toBeGreaterThanOrEqual(t0);
    expect(h[1]).toBeLessThanOrEqual(t0 + 3);
    expect(statSync(join(w.state, 'wake-handled')).mode & 0o777).toBe(0o600);
    expect(readdirSync(w.state).sort()).toEqual(['wake-handled', 'wake-init.json', 'wake-result.json']);
    expect(w.logLines()).toHaveLength(1);
  });

  it('quiet=2 cap=30 with the flag at now: the send starts after 2 s or more and under 10 s', () => {
    const w = world();
    w.goodLead('quiet=2', 'cap=30');
    const f = w.setFlag(nowSec());
    w.run();
    const s = w.starts();
    expect(s).toHaveLength(1);
    expect(s[0]!).toBeGreaterThanOrEqual(f + 2);
    expect(s[0]!).toBeLessThan(f + 10);
    expect(Number(w.field('waited'))).toBeGreaterThanOrEqual(2);
    expect(Number(w.field('waited'))).toBeLessThan(10);
    expect(w.handledNums()![0]).toBe(f);
  });

  it('quiet=30 cap=3: the cap decides, and the send starts after 3 s or more and under 10 s', () => {
    const w = world();
    w.goodLead('quiet=30', 'cap=3');
    w.setFlag(nowSec());
    const t0 = nowSec();
    w.run();
    const s = w.starts();
    expect(s).toHaveLength(1);
    expect(s[0]!).toBeGreaterThanOrEqual(t0 + 3);
    expect(s[0]!).toBeLessThan(t0 + 10);
    expect(Number(w.field('waited'))).toBeGreaterThanOrEqual(3);
    expect(Number(w.field('waited'))).toBeLessThan(10);
  });

  it('newer work restarts the wait: with quiet=4 and the flag at t0, a flag rewritten 1 s into the wait delays the send to t0+5 or later', () => {
    const w = world();
    w.goodLead('quiet=4', 'cap=30');
    const t0 = nowSec();
    const f0 = w.setFlag(t0);
    // the test's own helper rewrites the flag one second from now, while the wake waits
    spawn('/bin/sh', ['-c', `sleep 1; touch '${w.flag}'`], { stdio: 'ignore' }).unref();
    w.run();
    const s = w.starts();
    expect(s).toHaveLength(1);
    expect(s[0]!).toBeGreaterThanOrEqual(t0 + 5);
    expect(s[0]!).toBeLessThan(t0 + 15);
    expect(w.flagSec()).toBeGreaterThan(f0);
    expect(w.handledNums()![0]).toBe(w.flagSec());
    expect(w.runs()).toBe(1);
  });

  it('a second batch in one run: work that comes during the run is sent in a second run, and wake-handled holds the newer time', () => {
    const w = world();
    w.goodLead('quiet=0');
    const f0 = w.setFlag(nowSec() - 10);
    w.mark('claude.touch');
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.runs()).toBe(2);
    expect(w.logLines()).toHaveLength(2);
    for (const l of w.logLines()) expect(l).toMatch(LOG_RE);
    expect(w.flagSec()).toBeGreaterThan(f0);
    expect(w.handledNums()![0]).toBe(w.flagSec());
    // and nothing more is owed
    w.run();
    expect(w.runs()).toBe(2);
    expect(w.logLines()).toHaveLength(2);
  });

  it('the floor: two flags a second apart make one send, and the second send waits until the floor has passed', () => {
    const w = world({ floor: 4 });
    w.goodLead('quiet=0');
    w.setFlag(nowSec() - 10);
    w.mark('claude.touch');
    // the wake starts late in a second, where a floor counted in whole seconds can come up short (only when
    // the start lands after about .9 of it; the deterministic pin is the next test, across wakes)
    while (Date.now() % 1000 < 700) { /* wait for the late part of a second */ }
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    // the gap is measured to the millisecond, between the fake's two starts, each a few ms after the wake's own
    const s = w.startsMs();
    expect(s).toHaveLength(2);
    expect(s[1]! - s[0]!).toBeGreaterThanOrEqual(4 - 0.1);
    expect(s[1]! - s[0]!).toBeLessThan(15);
    expect(w.logLines()).toHaveLength(2);
  });

  it('the floor holds across wakes: the send start kept in wake-handled is a floor for the next process', () => {
    const w = world({ floor: 4 });
    w.goodLead('quiet=0');
    const t0 = nowSec();
    const f = w.setFlag(t0 - 3);
    writeFileSync(join(w.state, 'wake-handled'), `${f - 1} ${t0}\n`, { mode: 0o600 });
    w.run();
    const s = w.starts();
    expect(s).toHaveLength(1);
    expect(s[0]!).toBeGreaterThanOrEqual(t0 + 5);
    expect(s[0]!).toBeLessThan(t0 + 15);
  });

  it('the floor across wakes, started early in a second: no start in the last whole second of the floor', () => {
    // early in a second, the wake's checks fall early in each second, so a whole-second floor would start
    // inside second t0+4, less than 4 s after a start kept as t0 that may have come late in its second
    while (Date.now() % 1000 > 150) { /* wait for the start of a second */ }
    const w = world({ floor: 4 });
    w.goodLead('quiet=0');
    const t0 = nowSec();
    const f = w.setFlag(t0 - 3);
    writeFileSync(join(w.state, 'wake-handled'), `${f - 1} ${t0}\n`, { mode: 0o600 });
    w.run();
    const s = w.starts();
    expect(s).toHaveLength(1);
    expect(s[0]!).toBeGreaterThanOrEqual(t0 + 5);
    expect(s[0]!).toBeLessThan(t0 + 15);
  });

  it('the quiet window is a real quiet time: a flag changed late in its second is not answered a second early', () => {
    // the flag's time is read in whole seconds; a change at F+0.95 must still have its full quiet time
    while (Date.now() % 1000 > 150) { /* wait for the start of a second */ }
    const w = world();
    w.goodLead('quiet=2');
    const flagAt = w.setFlag(nowSec() - 2 + 0.95);
    w.run();
    const s = w.startsMs();
    expect(s).toHaveLength(1);
    expect(s[0]! - flagAt).toBeGreaterThanOrEqual(2);
    expect(s[0]! - flagAt).toBeLessThan(10);
  });

  it('quiet=0 and a floor of 0 still mean at once: a flag and a last start in this very second do not wait for the next', () => {
    // a wait of 0 that took a second more would start in second t+1, at the batch's next 1 s check
    while (Date.now() % 1000 < 400 || Date.now() % 1000 >= 500) { /* wait for the middle of a second */ }
    const w = world({ floor: 0 });
    w.goodLead('quiet=0');
    const t = nowSec();
    w.setFlag(t);
    writeFileSync(join(w.state, 'wake-handled'), `${t - 1} ${t}\n`, { mode: 0o600 });
    w.run();
    const s = w.starts();
    expect(s).toEqual([t]);
  });

  it('at most ROUNDS sends in one process, even when work keeps coming', () => {
    const w = world({ rounds: 2 });
    w.goodLead('quiet=0');
    w.setFlag(nowSec() - 10);
    w.mark('claude.touchall');
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.runs()).toBe(2);
    expect(w.logLines()).toHaveLength(2);
  });

  it('the lead file is read again for each round: a name rewritten during a run is the name of the next send', () => {
    const w = world();
    w.goodLead('quiet=0');
    w.setFlag(nowSec() - 10);
    w.mark('claude.touch');
    w.mark('claude.newlead', 'name=Other lead session\nquiet=0\n');
    w.run();
    const runs = w.argvRuns();
    expect(runs).toHaveLength(2);
    expect(runs[0]).toContain(`"${NAME}"`);
    expect(runs[1]).toContain('"Other lead session"');
    expect(runs[1]).not.toContain(`"${NAME}"`);
  });

  it('a lead file that goes bad during a run stops the next round with a lead=refused line', () => {
    const w = world();
    w.goodLead('quiet=0');
    w.setFlag(nowSec() - 10);
    w.mark('claude.touch');
    w.mark('claude.newlead', 'name=Say "hi"\n');
    w.run();
    expect(w.runs()).toBe(1);
    expect(w.logLines()).toHaveLength(2);
    expect(w.lastLine()).toMatch(/ lead=refused run=skipped seconds=0$/);
  });
});

describe('a wake-handled that cannot be written', () => {
  for (const kind of ['dir', 'ro'] as const) {
    it(`${kind === 'dir' ? 'a folder' : 'a read-only file'} in its place after the send: the run ends, with no second send`, () => {
      const w = world();
      w.goodLead('quiet=0');
      w.setFlag(nowSec() - 10);
      // new work arrives during the run, so an endless loop would show as more runs
      w.mark('claude.touchall');
      w.mark('claude.blockh', kind);
      const t = Date.now();
      expect(w.run(40_000)).toMatchObject({ code: 0, out: '', err: '' });
      expect(Date.now() - t).toBeLessThan(20_000);
      expect(w.runs()).toBe(1);
      expect(w.logLines()).toHaveLength(1);
    });
  }

  it('a FIFO in its place after the send: no hang', () => {
    const w = world();
    w.goodLead('quiet=0');
    w.setFlag(nowSec() - 10);
    w.mark('claude.touchall');
    w.mark('claude.blockh', 'fifo');
    const t = Date.now();
    expect(w.run(40_000)).toMatchObject({ code: 0, out: '', err: '' });
    expect(Date.now() - t).toBeLessThan(20_000);
    expect(w.runs()).toBe(1);
    expect(w.logLines()).toHaveLength(1);
  });

  it('a FIFO at wake-handled before the run: nothing starts, no hang', () => {
    const w = world();
    w.goodLead('quiet=0');
    w.setFlag(nowSec() - 10);
    execFileSync('/usr/bin/mkfifo', [join(w.state, 'wake-handled')]);
    const t = Date.now();
    expect(w.run(40_000)).toMatchObject({ code: 0, out: '', err: '' });
    expect(Date.now() - t).toBeLessThan(20_000);
    expect(w.started()).toBe(false);
  });
});

describe('sent= in the log', () => {
  const INIT = '{"type":"system","subtype":"init","tools":["SendMessage"]}';
  const RESULT = '{"type":"result","subtype":"success","is_error":false,"result":"done"}';
  // the real shape of a SendMessage call: seven keys (the summary is made up)
  const SUMMARY = 'Send wake test message to made-up lead';
  const input = (to = NAME, message = TEXT) => ({ to, message, summary: SUMMARY, type: 'message', recipient: to, recipient_kind: 'name', content: message });
  const use = (id: string, name = 'SendMessage', inp: unknown = input()) =>
    `{"type":"assistant","message":{"id":"msg_01","role":"assistant","content":[{"type":"tool_use","id":"${id}","name":"${name}","input":${JSON.stringify(inp)}}]}}`;
  const res = (id: string, content: string, isError?: boolean) =>
    `{"type":"user","message":{"role":"user","content":[{"tool_use_id":"${id}","type":"tool_result","content":${JSON.stringify(content)}${isError === undefined ? '' : `,"is_error":${isError}`}}]}}`;

  function sentIn(env: Record<string, string> | undefined, ...mid: string[]) {
    const w = world();
    w.goodLead('quiet=0');
    w.setFlag(nowSec() - 10);
    w.out([INIT, ...mid, RESULT]);
    expect(w.run(undefined, env)).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.lastLine()).toMatch(LOG_RE);
    return w.field('sent');
  }
  const sentFor = (...mid: string[]) => sentIn(undefined, ...mid);

  it('a summary with non-ASCII punctuation (dash, curly apostrophe, ellipsis, arrow) is delivered, in the C locale and in a UTF-8 one', () => {
    for (const summary of ['Wake lead — dashboard update', 'Lead’s dashboard', 'Something waiting…', 'Wake → lead']) {
      const call = use('toolu_01A', 'SendMessage', { ...input(), summary });
      for (const env of [undefined, { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' }]) {
        expect(sentIn(env, call, res('toolu_01A', 'ok'))).toBe('delivered');
      }
    }
  });

  it('a raw DEL byte in the summary: mismatch:summary', () => {
    expect(sentFor(use('toolu_01A', 'SendMessage', { ...input(), summary: 'Wake\u007flead' }), res('toolu_01A', 'ok'))).toBe('mismatch:summary');
  });

  it('another tool\'s exact-looking input before the one SendMessage call on the line: mismatch:count, not delivered', () => {
    const decoy = JSON.stringify(input());
    const wrong = JSON.stringify(input('Other lead session'));
    const line = `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_X","name":"Other","input":${decoy}},{"type":"tool_use","id":"toolu_01A","name":"SendMessage","input":${wrong}}]}}`;
    expect(sentFor(line, res('toolu_01A', 'ok'))).toBe('mismatch:count');
  });

  it('one call and one result that is not an error: delivered', () => {
    expect(sentFor(use('toolu_01A'), res('toolu_01A', 'Delivered to made-up', false))).toBe('delivered');
    expect(sentFor(use('toolu_01A'), res('toolu_01A', 'Message handed over'))).toBe('delivered');
  });

  it('a call line in the real program\'s full shape (the input and wire_tool_inputs both carry to, message and summary): delivered', () => {
    const wire = { to: NAME, message: TEXT, summary: SUMMARY };
    const line = `{"type":"assistant","message":{"model":"made-up-model","id":"msg_01","type":"message","role":"assistant","content":[{"type":"tool_use","id":"toolu_01A","name":"SendMessage","input":${JSON.stringify(input())},"caller":{"type":"direct"}}],"stop_reason":null,"usage":{"input_tokens":2,"output_tokens":24},"context_management":null},"parent_tool_use_id":null,"session_id":"00000000-0000-4000-8000-000000000001","wire_tool_inputs":{"toolu_01A":${JSON.stringify(wire)}}}`;
    const result = `{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_01A","type":"tool_result","content":[{"type":"text","text":${JSON.stringify(JSON.stringify({ success: true, message: `“${SUMMARY}” → ${NAME} (another session on this machine)`, msg_id: '00000000-0000-4000-8000-000000000002' }))}}]}]}}`;
    expect(sentFor(line, result)).toBe('delivered');
  });

  it('the keys of the input in the other order are still delivered', () => {
    const { to, message, summary, type, recipient, recipient_kind, content } = input();
    const reversed = { content, recipient_kind, recipient, type, summary, message, to };
    expect(sentFor(use('toolu_01A', 'SendMessage', reversed), res('toolu_01A', 'ok'))).toBe('delivered');
  });

  it('a result marked is_error: refused', () => {
    expect(sentFor(use('toolu_01A'), res('toolu_01A', 'something broke', true))).toBe('refused');
  });

  it('a result whose text begins "Not delivered" or "Not sent": refused', () => {
    expect(sentFor(use('toolu_01A'), res('toolu_01A', 'Not delivered: the receiver is paused'))).toBe('refused');
    expect(sentFor(use('toolu_01A'), res('toolu_01A', 'Not sent: no session with that name'))).toBe('refused');
  });

  it('two calls: mismatch, even when each is exact and has a result that is not an error', () => {
    expect(sentFor(use('toolu_01A'), res('toolu_01A', 'Delivered'), use('toolu_01B'), res('toolu_01B', 'Delivered'))).toBe('mismatch:calls');
  });

  it('two results for one call (the same result line twice): unknown', () => {
    const r = res('toolu_01A', 'Delivered');
    expect(sentFor(use('toolu_01A'), r, r)).toBe('unknown');
  });

  it('no call at all: unknown', () => {
    expect(sentFor()).toBe('unknown');
    expect(sentFor('{"type":"assistant","message":{"content":[{"type":"text","text":"I could not"}]}}')).toBe('unknown');
  });

  it('a call with no result, and a result for another tool: unknown', () => {
    expect(sentFor(use('toolu_01A'))).toBe('unknown');
    expect(sentFor(use('toolu_01B', 'Bash'), res('toolu_01B', 'ok', false))).toBe('unknown');
  });

  it('a result line over 64 KiB: unknown, even when it says it was not sent', () => {
    expect(sentFor(use('toolu_01A'), res('toolu_01A', `Not sent: ${'x'.repeat(70_000)}`, true))).toBe('unknown');
    expect(sentFor(use('toolu_01A'), res('toolu_01A', `ok ${'x'.repeat(70_000)}`))).toBe('unknown');
  });

  it('two SendMessage blocks in one line: not delivered, even with one result for the first', () => {
    const two = `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_01A","name":"SendMessage","input":${JSON.stringify(input())}},{"type":"tool_use","id":"toolu_01B","name":"SendMessage","input":${JSON.stringify(input())}}]}}`;
    expect(sentFor(two, res('toolu_01A', 'Delivered'))).toBe('mismatch:count');
  });

  it('a second "name":"SendMessage" inside the input of the one call: mismatch, not delivered', () => {
    const nested = use('toolu_01A', 'SendMessage', { ...input(), extra: { name: 'SendMessage' } });
    expect(sentFor(nested, res('toolu_01A', 'Delivered'))).toBe('mismatch:count');
  });

  it('a second call on a line that cannot be read, after a first call with its result: mismatch, not delivered', () => {
    const nested = use('toolu_01B', 'SendMessage', { ...input(), extra: { name: 'SendMessage' } });
    expect(sentFor(use('toolu_01A'), res('toolu_01A', 'Delivered'), nested)).toBe('mismatch:calls');
  });

  it('the real result text of a delivered call: delivered', () => {
    const real = `{"success":true,"message":"“Send wake test” → ${NAME} (another Claude session …)","msg_id":"msg_made_up"}`;
    expect(sentFor(use('toolu_01A'), res('toolu_01A', real))).toBe('delivered');
  });

  it('one line holding the result for the call and a second result saying "Not sent": unknown', () => {
    const both = '{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_01A","type":"tool_result","content":"ok"},{"tool_use_id":"toolu_01B","type":"tool_result","content":"Not sent"}]}}';
    expect(sentFor(use('toolu_01A'), both)).toBe('unknown');
  });

  describe('mismatch: the call is not exactly the fixed message to the named session', () => {
    it('a call to another name', () => {
      expect(sentFor(use('toolu_01A', 'SendMessage', input('Other lead session')), res('toolu_01A', 'Delivered'))).toBe('mismatch:to');
    });
    it('a call to a name that only begins with the name', () => {
      expect(sentFor(use('toolu_01A', 'SendMessage', input(`${NAME} two`)), res('toolu_01A', 'Delivered'))).toBe('mismatch:to');
    });
    it('the right name with other text', () => {
      expect(sentFor(use('toolu_01A', 'SendMessage', input(NAME, 'something else entirely')), res('toolu_01A', 'Delivered'))).toBe('mismatch:message');
    });
    it('the right name with the text and more after it', () => {
      expect(sentFor(use('toolu_01A', 'SendMessage', input(NAME, `${TEXT} and more`)), res('toolu_01A', 'Delivered'))).toBe('mismatch:message');
    });
    it('two calls, one right and one wrong', () => {
      expect(sentFor(use('toolu_01A'), res('toolu_01A', 'Delivered'), use('toolu_01B', 'SendMessage', input('Other lead session')), res('toolu_01B', 'Delivered'))).toBe('mismatch:calls');
    });
    it('a call with no input at all, or with "to" twice (the per-line counts)', () => {
      expect(sentFor(use('toolu_01A', 'SendMessage', {}), res('toolu_01A', 'Delivered'))).toBe('mismatch:count');
      const twice = `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_01A","name":"SendMessage","input":{"to":"${NAME}","message":"${TEXT}","to":"Other lead session"}}]}}`;
      expect(sentFor(twice, res('toolu_01A', 'Delivered'))).toBe('mismatch:count');
    });
    it('the seven keys with one missing, or a key that is not one of the seven', () => {
      const { recipient_kind, ...six } = input();
      expect(sentFor(use('toolu_01A', 'SendMessage', six), res('toolu_01A', 'Delivered'))).toBe('mismatch:keys');
      expect(sentFor(use('toolu_01A', 'SendMessage', { ...six, kind: 'name' }), res('toolu_01A', 'Delivered'))).toBe('mismatch:keys');
      expect(recipient_kind).toBe('name');
    });
    it('an exact call padded past 64 KiB by an extra key', () => {
      const padded = use('toolu_01A', 'SendMessage', { ...input(), pad: 'x'.repeat(70_000) });
      expect(sentFor(padded, res('toolu_01A', 'Delivered'))).toBe('mismatch:size');
    });
    it('an extra key in the input, and a latch is written', () => {
      const w = world();
      w.goodLead('quiet=0');
      w.setFlag(nowSec() - 10);
      w.out([INIT, use('toolu_01A', 'SendMessage', { ...input(), extra: 'steer' }), res('toolu_01A', 'Delivered'), RESULT]);
      expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
      expect(w.field('sent')).toBe('mismatch:keys');
      expect(lstatSync(join(w.state, 'wake-mismatch')).isFile()).toBe(true);
    });
    it('a nested "to" and no top-level "to"', () => {
      const nested = use('toolu_01A', 'SendMessage', { message: TEXT, x: { to: NAME } });
      expect(sentFor(nested, res('toolu_01A', 'Delivered'))).toBe('mismatch:keys');
    });
    it('a duplicated "message" key', () => {
      const dup = `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_01A","name":"SendMessage","input":{"to":"${NAME}","message":"${TEXT}","message":"${TEXT}","summary":"${SUMMARY}","type":"message","recipient":"${NAME}","recipient_kind":"name","content":"${TEXT}"}}]}}`;
      expect(sentFor(dup, res('toolu_01A', 'Delivered'))).toBe('mismatch:count');
    });
    it('two exact calls on separate lines, with one result for the first', () => {
      expect(sentFor(use('toolu_01A'), res('toolu_01A', 'Delivered'), use('toolu_01B'))).toBe('mismatch:calls');
    });
    for (const key of ['to', 'recipient', 'message', 'content', 'type', 'recipient_kind']) {
      it(`a wrong value for ${key}`, () => {
        expect(sentFor(use('toolu_01A', 'SendMessage', { ...input(), [key]: 'something else' }), res('toolu_01A', 'Delivered'))).toBe(`mismatch:${key}`);
      });
    }
    describe('the summary is free text of 1 to 200 plain bytes', () => {
      const withSummary = (s: string) => use('toolu_01A', 'SendMessage', { ...input(), summary: s });
      it('0 bytes', () => {
        expect(sentFor(withSummary(''), res('toolu_01A', 'Delivered'))).toBe('mismatch:summary');
      });
      it('201 bytes', () => {
        expect(sentFor(withSummary('a'.repeat(201)), res('toolu_01A', 'Delivered'))).toBe('mismatch:summary');
      });
      it('a quote in it (a backslash in the line)', () => {
        expect(sentFor(withSummary('say "hi"'), res('toolu_01A', 'Delivered'))).toBe('mismatch:summary');
      });
      it('a closing brace in it', () => {
        expect(sentFor(withSummary('a } b'), res('toolu_01A', 'Delivered'))).toBe('mismatch:keys');
      });
      it('exactly 200 plain bytes: delivered', () => {
        expect(sentFor(withSummary('a'.repeat(200)), res('toolu_01A', 'Delivered'))).toBe('delivered');
      });
    });
    it('mismatch wins over a refused result', () => {
      expect(sentFor(use('toolu_01A', 'SendMessage', input('Other lead session')), res('toolu_01A', 'Not sent: x', true))).toBe('mismatch:to');
    });
  });
});

describe('the latch after a mismatch', () => {
  const INIT = '{"type":"system","subtype":"init","tools":["SendMessage"]}';
  const RESULT = '{"type":"result","subtype":"success","is_error":false,"result":"done"}';
  const wrong = `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_01A","name":"SendMessage","input":{"to":"Other lead session","message":"${TEXT}","summary":"made up","type":"message","recipient":"Other lead session","recipient_kind":"name","content":"${TEXT}"}}]}}`;
  const ok = '{"type":"user","message":{"content":[{"tool_use_id":"toolu_01A","type":"tool_result","content":"Delivered"}]}}';

  function mismatched() {
    const w = world();
    w.goodLead('quiet=0');
    const t = nowSec();
    w.setFlag(t - 20);
    w.out([INIT, wrong, ok, RESULT]);
    w.run();
    expect(w.field('sent')).toBe('mismatch:to');
    expect(w.runs()).toBe(1);
    return { w, t };
  }

  it('records the lead file\'s inode and mtime in state/wake-mismatch, plain, mode 600', () => {
    const { w } = mismatched();
    const f = join(w.state, 'wake-mismatch');
    expect(lstatSync(f).isFile()).toBe(true);
    expect(statSync(f).mode & 0o777).toBe(0o600);
    const lead = statSync(join(w.spool, 'lead'));
    expect(readFileSync(f, 'utf8')).toBe(`${lead.ino} ${Math.floor(lead.mtimeMs / 1000)}\n`);
  });

  it('the latch is written even when wake-handled cannot be written', () => {
    const w = world();
    w.goodLead('quiet=0');
    w.setFlag(nowSec() - 20);
    w.out([INIT, wrong, ok, RESULT]);
    w.mark('claude.blockh', 'ro');
    expect(w.run(40_000)).toMatchObject({ code: 0, out: '', err: '' });
    expect(lstatSync(join(w.state, 'wake-mismatch')).isFile()).toBe(true);
    expect(w.field('sent')).toBe('mismatch:to');
  });

  it('the next flag gives lead=held, and nothing starts', () => {
    const { w, t } = mismatched();
    w.setFlag(t - 10);
    w.run();
    expect(w.runs()).toBe(1);
    expect(w.lastLine()).toMatch(HELD_RE);
    expect(w.logLines()).toHaveLength(2);
    // and again, one line a skipped run
    w.setFlag(t - 5);
    w.run();
    expect(w.runs()).toBe(1);
    expect(w.logLines()).toHaveLength(3);
    expect(w.lastLine()).toMatch(HELD_RE);
  });

  it('a wake with no new work logs nothing, held or not', () => {
    const { w } = mismatched();
    w.run();
    expect(w.logLines()).toHaveLength(1);
  });

  it('after the lead file is rewritten, the next flag sends again, and the latch is gone', () => {
    const { w, t } = mismatched();
    w.goodLead('quiet=0');
    // a different time, whatever the clock's second
    utimesSync(join(w.spool, 'lead'), t - 100, t - 100);
    w.setFlag(t - 10);
    w.out([INIT, RESULT]);
    w.run();
    expect(w.runs()).toBe(2);
    expect(w.field('lead')).toBe('ok');
    expect(existsSync(join(w.state, 'wake-mismatch'))).toBe(false);
  });

  it('a link at wake-mismatch gives lead=held, and nothing starts', () => {
    const w = world();
    w.goodLead('quiet=0');
    w.setFlag(nowSec() - 10);
    writeFileSync(join(w.root, 'target'), 'keep\n');
    symlinkSync(join(w.root, 'target'), join(w.state, 'wake-mismatch'));
    w.run();
    expect(w.started()).toBe(false);
    expect(w.lastLine()).toMatch(HELD_RE);
    expect(readFileSync(join(w.root, 'target'), 'utf8')).toBe('keep\n');
  });

  it('a folder at wake-mismatch gives lead=held, and nothing starts', () => {
    const w = world();
    w.goodLead('quiet=0');
    w.setFlag(nowSec() - 10);
    mkdirSync(join(w.state, 'wake-mismatch'));
    w.run();
    expect(w.started()).toBe(false);
    expect(w.lastLine()).toMatch(HELD_RE);
  });
});

describe('bounded reads', () => {
  for (const [label, bytes] of [['2 MiB', 2 * 1024 * 1024], ['4 MiB', 4 * 1024 * 1024]] as const) {
    it(`a ${label} line, then 200 KiB, then the result: the run ends inside the bound with the short last line kept`, () => {
      const w = world();
      w.goodLead('quiet=0');
      w.setFlag(nowSec() - 10);
      w.mark('claude.big', String(bytes));
      const t = Date.now();
      expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
      expect(Date.now() - t).toBeLessThan(20_000);
      expect(w.field('run')).toBe('0');
      expect(w.field('lead')).toBe('ok');
      expect(w.field('sent')).toBe('unknown');
      expect(readFileSync(join(w.state, 'wake-init.json'), 'utf8')).toBe('{"type":"system","subtype":"init","n":1}\n');
      expect(readFileSync(join(w.state, 'wake-result.json'), 'utf8')).toBe('{"type":"result","n":3}\n');
      expect(w.logLines()).toHaveLength(1);
    });
  }
});

describe('links and other things at wake-handled and at the flag', () => {
  it('a link at state/wake-handled starts nothing through it, and its target is untouched', () => {
    const w = world();
    w.goodLead('quiet=0');
    w.setFlag(nowSec() - 10);
    writeFileSync(join(w.root, 'target'), 'keep\n');
    symlinkSync(join(w.root, 'target'), join(w.state, 'wake-handled'));
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(readFileSync(join(w.root, 'target'), 'utf8')).toBe('keep\n');
    expect(w.started()).toBe(false);
  });

  it('a folder at state/wake-handled starts nothing', () => {
    const w = world();
    w.goodLead('quiet=0');
    w.setFlag(nowSec() - 10);
    mkdirSync(join(w.state, 'wake-handled'));
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.started()).toBe(false);
    expect(readdirSync(join(w.state, 'wake-handled'))).toEqual([]);
  });

  it('a flag that is a link, a folder or a FIFO starts nothing, and logs nothing', () => {
    for (const kind of ['link', 'folder', 'fifo'] as const) {
      const w = world();
      w.goodLead('quiet=0');
      if (kind === 'link') {
        const real = join(w.root, 'real-flag');
        writeFileSync(real, '');
        utimesSync(real, nowSec() - 10, nowSec() - 10);
        symlinkSync(real, w.flag);
      } else if (kind === 'folder') {
        mkdirSync(w.flag);
      } else {
        execFileSync('/usr/bin/mkfifo', [w.flag]);
      }
      expect(w.run(40_000), kind).toMatchObject({ code: 0, out: '', err: '' });
      expect(w.started(), kind).toBe(false);
      expect(w.logText(), kind).toBe('');
    }
  });
});
