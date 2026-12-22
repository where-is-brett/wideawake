import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runZsh } from './harness.ts';

const script = join(import.meta.dirname, 'wake');
const MCP = join(import.meta.dirname, 'empty-mcp.json');
const LEAD = '0123abcd-4567-89ab-cdef-0123456789ab';
const NAME = 'Product lead session';
const TABLE_LINE = 'readonly ENV=/usr/bin/env ID=/usr/bin/id LIMIT=120';

// The program this was written against, and the help line of each flag the wake job uses, as `claude --help`
// printed them (version below, recorded on 2026-12-03). The `flags exist` test reads this text.
export const RECORDED_VERSION = '2.1.330 (Claude Code)';
export const RECORDED_HELP = String.raw`
  --allowedTools, --allowed-tools <tools...>
  --disable-slash-commands              Disable all skills and commands
  --mcp-config <configs...>             Load MCP servers from JSON files or
  --model <model>                       Model for the current session. Use an
  --no-session-persistence              Don't save sessions to disk; they can't
  --output-format <format>              Output format (only works with --print):
  --permission-mode <mode>              Permission mode to use for the session
  -p, --print                           Print response and exit (useful for
  --safe-mode                           Start with all customizations
  --setting-sources <sources>           Comma-separated list of setting sources
  --strict-mcp-config                   Only use MCP servers from --mcp-config,
  --tools <tools...>                    Built-in tools to make available: "" for
  --verbose                             Override the verbose setting
`;

// The probe (2026-12-03): the fixed argument list run once with the prompt "Reply with the word ok", from an
// empty folder, with the real program inside the sandbox. It was accepted as is, with --setting-sources ""
// (so the fallback "local" is not used). The init event listed these tools and no others. The model call
// itself could not reach the network from the sandbox (api_retry events), which does not touch the init event.
export const PROBED_TOOLS = ['SendMessage'];
export const PROBED_INIT = { type: 'system', subtype: 'init', tools: PROBED_TOOLS, mcp_servers: [], slash_commands: [], skills: [], permissionMode: 'dontAsk' };

// The argument list is fixed; only the name varies.
const argvFor = (name: string, dir: string) => [
  '-p', `Send the session named "${name}" exactly this message and nothing else: the dashboard has something waiting. Call SendMessage once. If it is refused, or the name matches more than one session, stop: do not retry and do not pick a session.`,
  '--model', 'haiku', '--safe-mode', '--strict-mcp-config', '--mcp-config', `${dir}/empty-mcp.json`,
  '--setting-sources', '', '--tools', 'SendMessage', '--allowedTools', 'SendMessage', '--permission-mode', 'dontAsk',
  '--disable-slash-commands', '--no-session-persistence', '--output-format', 'stream-json', '--verbose',
];

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const FAKE_CLAUDE = (logs: string) => `#!/bin/sh
logs='${logs}'
if [ -f "$logs/claude.sleep" ]; then exec sleep 200; fi
if [ -f "$logs/claude.closed" ]; then exec >&- 2>&-; exec sleep 200; fi
for a in "$@"; do printf '%s\\n' "$a"; done > "$logs/argv.txt"
pwd -P > "$logs/cwd.txt"
if [ -t 0 ]; then echo tty > "$logs/stdin.txt"; else n=$(cat | wc -c | tr -d " "); echo "eof $n" > "$logs/stdin.txt"; fi
env > "$logs/envfull.txt"
env | sed 's/=.*//' | sort | tr '\\n' ',' > "$logs/env.txt"
printf '%s\\n' '{"type":"system","subtype":"init","n":1}'
printf '%s\\n' '{"type":"assistant","n":2}'
printf '%s\\n' '{"type":"result","n":3}'
if [ -f "$logs/claude.exit" ]; then exit "$(cat "$logs/claude.exit")"; fi
exit 0
`;

interface Opts { uid?: number; mode?: number; limit?: number; settings?: string[] }

function world(o: Opts = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wideawake-wake-run-')));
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
  writeFileSync(join(home, '.local', 'bin', 'claude'), FAKE_CLAUDE(logs));
  chmodSync(join(home, '.local', 'bin', 'claude'), 0o755);
  const text = readFileSync(script, 'utf8');
  if (text.split('\n').filter((l) => l === TABLE_LINE).length !== 1) throw new Error('program-table line not found');
  const copy = join(bin, 'wake');
  writeFileSync(copy, text.replace(TABLE_LINE, TABLE_LINE.replace('LIMIT=120', `LIMIT=${o.limit ?? 120}`)));
  chmodSync(copy, 0o755);
  writeFileSync(join(base, 'spool', 'flag'), '');
  const settings = join(bin, 'settings');
  writeFileSync(settings, `${(o.settings ?? [
    `uid=${o.uid ?? process.getuid!()}`, 'user=tester', `home=${home}`, `base=${base}`, 'host=dashboard.example.test', `claude=${home}/.local/bin/claude`,
  ]).join('\n')}\n`);
  chmodSync(settings, o.mode ?? 0o644);
  const w = {
    root, home, base, bin, logs,
    spool: join(base, 'spool'),
    state: join(base, 'state'),
    log: join(base, 'log', 'wake.log'),
    lead(text: string | null = `name=${NAME}\nquiet=0\n`) { if (text !== null) writeFileSync(join(base, 'spool', 'lead'), text); },
    run() { return runZsh(copy, [], { path: '/usr/bin:/bin', home, cwd: root }); },
    logText() { return existsSync(w.log) ? readFileSync(w.log, 'utf8') : ''; },
    lastLine() { const t = w.logText().trimEnd().split('\n'); return t[t.length - 1] ?? ''; },
    field(name: string) { const m = new RegExp(`(?:^| )${name}=(\\S*)`).exec(w.lastLine()); return m ? m[1] : undefined; },
    started() { return existsSync(join(logs, 'argv.txt')) || existsSync(join(logs, 'cwd.txt')); },
    rec(name: string) { return readFileSync(join(logs, name), 'utf8'); },
  };
  return w;
}

describe('the run', () => {
  it('starts the program with the fixed argument list, in the empty folder, clean', () => {
    const w = world();
    w.lead();
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.rec('argv.txt').split('\n').slice(0, -1)).toEqual(argvFor(NAME, w.bin));
    const argv = w.rec('argv.txt').split('\n');
    expect(argv).toContain('--tools');
    expect(argv[argv.indexOf('--tools') + 1]).toBe('SendMessage');
    expect(argv[argv.indexOf('--allowedTools') + 1]).toBe('SendMessage');
    expect(argv[argv.indexOf('--setting-sources') + 1]).toBe('');
    expect(w.rec('cwd.txt').trim()).toBe(join(w.bin, 'empty'));
    // HOME, LOGNAME, PATH and USER are the four the script gives; PWD, SHLVL and _ are what the fake's own /bin/sh adds (as measured).
    expect(w.rec('env.txt')).toBe('HOME,LOGNAME,PATH,PWD,SHLVL,USER,_,');
    expect(w.field('lead')).toBe('ok');
    expect(w.field('run')).toBe('0');
    expect(w.field('seconds')).toMatch(/^[0-9]+$/);
    expect(w.logText().split('\n').filter((l) => l !== '')).toHaveLength(1);
    expect(w.lastLine()).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ uid=\d+ lead=ok sent=unknown waited=\d+ run=0 seconds=\d+$/);
  });

  it('keeps the first line and the last line of the output, and nothing else', () => {
    const w = world();
    w.lead();
    w.run();
    expect(readFileSync(join(w.state, 'wake-init.json'), 'utf8')).toBe('{"type":"system","subtype":"init","n":1}\n');
    expect(readFileSync(join(w.state, 'wake-result.json'), 'utf8')).toBe('{"type":"result","n":3}\n');
    expect(readdirSync(w.state).sort()).toEqual(['wake-handled', 'wake-init.json', 'wake-result.json']);
    expect(readdirSync(w.spool).sort()).toEqual(['flag', 'lead']);
  });

  it('logs the exit code of the program', () => {
    const w = world();
    w.lead();
    writeFileSync(join(w.logs, 'claude.exit'), '3');
    w.run();
    expect(w.field('run')).toBe('3');
  });

  it('lead without a trailing newline is accepted, and a name shaped like an id too', () => {
    const w = world();
    w.lead(`name=${LEAD}\nquiet=0`);
    w.run();
    expect(w.field('lead')).toBe('ok');
    expect(w.rec('argv.txt')).toContain(`Send the session named "${LEAD}" exactly`);
  });
});

describe('flags exist in this claude', () => {
  it('every flag of the argument list is in the recorded help text', () => {
    const flags = argvFor(NAME, '/x').filter((a) => /^-/.test(a) && a !== '');
    expect(flags.length).toBeGreaterThan(10);
    for (const f of flags) {
      const re = new RegExp(`^  (?:-[a-z], )?(?:--[A-Za-z-]+, )?${f.replace(/[-]/g, '\\-')}(?: |,|$)`, 'm');
      expect(RECORDED_HELP, f).toMatch(re);
    }
  });

  it('records the program version and a probed tool list that holds the one tool', () => {
    expect(RECORDED_VERSION).toBe('2.1.330 (Claude Code)');
    expect(PROBED_INIT.tools).toEqual(['SendMessage']);
  });

  it('the script holds one tool line and the shipped limit', () => {
    const text = readFileSync(script, 'utf8');
    expect(text.split('\n').filter((l) => l === 'readonly SEND_TOOL=SendMessage')).toHaveLength(1);
    expect(text.split('\n').filter((l) => l === TABLE_LINE)).toHaveLength(1);
    expect(text).not.toMatch(/--tools\s+""/);
  });
});

describe('a lead that is refused starts nothing', () => {
  const cases: Array<[string, (w: ReturnType<typeof world>) => void]> = [
    ['today\'s bare id line', (w) => w.lead(`${LEAD}\n`)],
    ['a second line', (w) => w.lead(`name=${NAME}\nsecond\n`)],
    ['a second empty line', (w) => w.lead(`name=${NAME}\n\n`)],
    ['a trailing space', (w) => w.lead(`name=${NAME} \n`)],
    ['10 KB', (w) => w.lead(`name=${NAME}\n${'a'.repeat(10_240)}`)],
    ['a link', (w) => { writeFileSync(join(w.root, 'real-lead'), `name=${NAME}\nquiet=0\n`); symlinkSync(join(w.root, 'real-lead'), join(w.spool, 'lead')); }],
    ['no file', () => {}],
    ['an empty file', (w) => w.lead('')],
    ['a NUL after the name', (w) => w.lead(`name=${NAME}\0junk\n`)],
    ['a NUL inside the name', (w) => w.lead('name=Product\0lead session\n')],
    ['a bad name', (w) => w.lead('name=Product_lead\n')],
    ['a name with a shell word', (w) => w.lead('name=$(touch x)\n')],
  ];
  for (const [name, setup] of cases) {
    it(name, () => {
      const w = world();
      setup(w);
      const r = w.run();
      expect(r).toMatchObject({ code: 0, out: '', err: '' });
      expect(w.field('lead')).toBe('refused');
      expect(w.field('run')).toBe('skipped');
      expect(w.started()).toBe(false);
      expect(existsSync(join(w.state, 'wake-handled'))).toBe(false);
    });
  }
});

describe('stops and limits', () => {
  it('another account: exit 0, no log, no start', () => {
    const w = world({ uid: process.getuid!() + 1 });
    w.lead();
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(existsSync(w.log)).toBe(false);
    expect(w.started()).toBe(false);
    expect(readdirSync(w.state)).toEqual([]);
  });

  it('misshapen settings stop at once', () => {
    for (const o of [{ mode: 0o666 }, { settings: ['uid=1'] }]) {
      const w = world(o);
      w.lead();
      expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
      expect(existsSync(w.log)).toBe(false);
      expect(w.started()).toBe(false);
    }
  });

  describe('the optional heavy line', () => {
    // The six lines the world writes by default, rebuilt from the world's own values.
    const withLines = (extra: string[], at = -1) => {
      const probe = world();
      const six = [
        `uid=${process.getuid!()}`, 'user=tester', `home=${probe.home}`, `base=${probe.base}`, 'host=dashboard.example.test', `claude=${probe.home}/.local/bin/claude`,
      ];
      const lines = at < 0 ? [...six, ...extra] : [...six.slice(0, at), ...extra, ...six.slice(at)];
      const w = world({ settings: lines });
      // The second world has its own folders: write its own values into the lines.
      const own = lines.map((l) => l.replaceAll(probe.home, w.home).replaceAll(probe.base, w.base));
      writeFileSync(join(w.bin, 'settings'), `${own.join('\n')}\n`);
      chmodSync(join(w.bin, 'settings'), 0o644);
      return w;
    };

    it.each([
      ['heavy=on after the six', ['heavy=on'], -1],
      ['heavy=On after the six', ['heavy=On'], -1],
      ['heavy=off after the six', ['heavy=off'], -1],
      ['heavy= with no value', ['heavy='], -1],
      ['heavy=on first', ['heavy=on'], 0],
      ['heavy=on in the middle', ['heavy=on'], 3],
    ] as [string, string[], number][])('is tolerated: %s', (_name, extra, at) => {
      const w = withLines(extra, at);
      w.lead();
      expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
      expect(w.started()).toBe(true);
      expect(w.field('run')).toBe('0');
    });

    it.each([
      ['heavy twice', ['heavy=on', 'heavy=on']],
      ['heavy and a second heavy with another value', ['heavy=on', 'heavy=off']],
      ['heavy plus extra=1 (eight lines)', ['heavy=on', 'extra=1']],
      ['a seventh line that is not heavy', ['extra=1']],
      ['a seventh line whose key only starts with heavy', ['heavyx=on']],
    ] as [string, string[]][])('still stops at once: %s', (_name, extra) => {
      const w = withLines(extra);
      w.lead();
      expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
      expect(existsSync(w.log)).toBe(false);
      expect(w.started()).toBe(false);
    });
  });

  it('a flag not newer than the last one answered starts nothing, and a newer one runs', () => {
    const w = world();
    w.lead();
    w.run();
    expect(w.field('run')).toBe('0');
    rmSync(join(w.logs, 'argv.txt'));
    rmSync(join(w.logs, 'cwd.txt'));
    w.run();
    expect(w.started()).toBe(false);
    expect(w.logText().split('\n').filter((l) => l !== '')).toHaveLength(1);
    // the last send started 61 s ago, so the floor between sends has passed and the test need not wait it out
    const handled = join(w.state, 'wake-handled');
    const [flagSeconds] = readFileSync(handled, 'utf8').trim().split(' ');
    writeFileSync(handled, `${flagSeconds} ${Math.floor(Date.now() / 1000) - 61}\n`);
    const later = new Date(Date.now() + 2_000);
    utimesSync(join(w.spool, 'flag'), later, later);
    w.run();
    expect(w.field('run')).toBe('0');
    expect(existsSync(join(w.logs, 'argv.txt'))).toBe(true);
    expect(w.logText().split('\n').filter((l) => l !== '')).toHaveLength(2);
  });

  it('a program that runs over the limit is cut: run=timeout', () => {
    const w = world({ limit: 2 });
    w.lead();
    writeFileSync(join(w.logs, 'claude.sleep'), '');
    const t = Date.now();
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(Date.now() - t).toBeLessThan(20_000);
    expect(w.field('run')).toBe('timeout');
    expect(Number(w.field('seconds'))).toBeGreaterThanOrEqual(2);
    expect(Number(w.field('seconds'))).toBeLessThan(10);
  }, 60_000);

  it('a link at the log, at wake-handled or at wake-init.json starts nothing through it', () => {
    for (const name of ['log/wake.log', 'state/wake-handled', 'state/wake-init.json']) {
      const w = world();
      w.lead();
      writeFileSync(join(w.root, 'target'), 'keep\n');
      symlinkSync(join(w.root, 'target'), join(w.base, name));
      expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
      expect(readFileSync(join(w.root, 'target'), 'utf8')).toBe('keep\n');
      expect(w.started()).toBe(false);
    }
  });
});

describe('a program that closes its output and keeps running', () => {
  it('is killed at the limit and reaped: run=timeout, and the job ends', () => {
    const w = world({ limit: 2 });
    w.lead();
    writeFileSync(join(w.logs, 'claude.closed'), '');
    const t = Date.now();
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(Date.now() - t).toBeLessThan(20_000);
    expect(w.field('run')).toBe('timeout');
    expect(Number(w.field('seconds'))).toBeGreaterThanOrEqual(2);
    expect(Number(w.field('seconds'))).toBeLessThan(10);
  }, 60_000);
});

describe('standard input, environment values and the shared functions', () => {
  it('the program reads end of file on standard input at once, with nothing in it', () => {
    const w = world();
    w.lead();
    w.run();
    expect(w.rec('stdin.txt').trim()).toBe('eof 0');
  });

  it('HOME, USER, LOGNAME and PATH carry the values from the settings and the fixed path', () => {
    const w = world();
    w.lead();
    w.run();
    const env = w.rec('envfull.txt').split('\n');
    expect(env).toContain(`HOME=${w.home}`);
    expect(env).toContain('USER=tester');
    expect(env).toContain('LOGNAME=tester');
    expect(env).toContain('PATH=/usr/bin:/bin:/usr/sbin:/sbin');
  });

  it('the wake holds no here-doc and no here-string', () => {
    expect(readFileSync(script, 'utf8')).not.toContain('<<');
  });

  it('the functions shared with the courier are byte-identical in both files', () => {
    const body = (text: string, fn: string) => {
      const m = new RegExp(`^${fn}\\(\\) \\{\\n[\\s\\S]*?^\\}\\n`, 'm').exec(text);
      if (!m) throw new Error(`${fn} not found`);
      return m[0];
    };
    const courier = readFileSync(join(import.meta.dirname, 'courier'), 'utf8');
    const wake = readFileSync(script, 'utf8');
    for (const fn of ['read_settings', 'dir_ok', 'enter']) expect(body(wake, fn), fn).toBe(body(courier, fn));
  });
});
