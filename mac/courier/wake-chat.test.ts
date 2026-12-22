import { spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runZsh } from './harness.ts';

// The wake tells a chat from a tap: spool/flag-chat, written beside spool/flag, makes a send at once (chat wait
// 0, the floor not applied, 30 s between chat sends); taps still batch on the tap wait and the floor.
// Made-up names throughout. The test copy takes its own values for the lines `readonly FLOOR=60 ROUNDS=10`
// and `readonly CHAT_SPACING=30`, as wake-by-name.test.ts does for the first.

vi.setConfig({ testTimeout: 90_000 });

const script = join(import.meta.dirname, 'wake');
const MCP = join(import.meta.dirname, 'empty-mcp.json');
const FLOOR_LINE = 'readonly FLOOR=60 ROUNDS=10';
const SPACING_LINE = 'readonly CHAT_SPACING=30';
const NAME = 'Example lead';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

// Every run appends the epoch second it started to starts.txt, and the same to the millisecond to starts-ms.txt.
const FAKE_CLAUDE = (logs: string) => `#!/bin/sh
logs='${logs}'
date +%s >> "$logs/starts.txt"
/bin/zsh -fc 'zmodload zsh/datetime; printf "%.3f\\n" $EPOCHREALTIME' >> "$logs/starts-ms.txt"
printf '%s\\n' '{"type":"system","subtype":"init","n":1}'
printf '%s\\n' '{"type":"assistant","n":2}'
printf '%s\\n' '{"type":"result","n":3}'
exit 0
`;

const nowSec = () => Math.floor(Date.now() / 1000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (sec: number) => { while (Date.now() < sec * 1000) await sleep(100); };

interface Opts { floor?: number; spacing?: number }

function world(o: Opts = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wideawake-wake-chat-')));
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
  let text = readFileSync(script, 'utf8');
  if (o.floor !== undefined) {
    if (text.split('\n').filter((l) => l === FLOOR_LINE).length !== 1) throw new Error('the floor line is not in the wake');
    text = text.replace(FLOOR_LINE, FLOOR_LINE.replace('FLOOR=60', `FLOOR=${o.floor}`));
  }
  if (o.spacing !== undefined) {
    if (text.split('\n').filter((l) => l === SPACING_LINE).length !== 1) throw new Error('the chat spacing line is not in the wake');
    text = text.replace(SPACING_LINE, `readonly CHAT_SPACING=${o.spacing}`);
  }
  const copy = join(bin, 'wake');
  writeFileSync(copy, text);
  chmodSync(copy, 0o755);
  const settings = join(bin, 'settings');
  writeFileSync(settings, `${[
    `uid=${process.getuid!()}`, 'user=tester', `home=${home}`, `base=${base}`, 'host=dashboard.example.test', `claude=${home}/.local/bin/claude`,
  ].join('\n')}\n`);
  chmodSync(settings, 0o644);
  const flag = join(base, 'spool', 'flag');
  const chat = join(base, 'spool', 'flag-chat');
  const w = {
    root, home, base, bin, logs, flag, chat,
    spool: join(base, 'spool'),
    state: join(base, 'state'),
    log: join(base, 'log', 'wake.log'),
    lead(t: string) { writeFileSync(join(base, 'spool', 'lead'), t); },
    /** A tap flag with the modification time `sec` (epoch seconds). */
    setTap(sec: number) { writeFileSync(flag, ''); utimesSync(flag, sec, sec); return sec; },
    /** A chat flag, as the courier writes it: flag-chat first, then flag, both at `sec`. */
    setChat(sec: number) { writeFileSync(chat, ''); utimesSync(chat, sec, sec); return w.setTap(sec); },
    handled(t: string) { writeFileSync(join(base, 'state', 'wake-handled'), t, { mode: 0o600 }); },
    handledText() { const f = join(base, 'state', 'wake-handled'); return existsSync(f) ? readFileSync(f, 'utf8') : undefined; },
    run(timeout?: number) { return runZsh(copy, [], { path: '/usr/bin:/bin', home, cwd: root, ...(timeout ? { timeout } : {}) }); },
    /** Starts the wake without waiting; the caller waits for `done` or calls `kill`. */
    start() {
      const child = spawn('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin', `HOME=${home}`, '/bin/zsh', '-f', copy], { cwd: root, stdio: 'ignore' });
      const done = new Promise<number>((r) => child.on('exit', (c) => r(c ?? -1)));
      return { done, kill() { child.kill('SIGKILL'); } };
    },
    logLines() { return existsSync(w.log) ? readFileSync(w.log, 'utf8').split('\n').filter((l) => l !== '') : []; },
    field(name: string) { const t = w.logLines(); const m = new RegExp(`(?:^| )${name}=(\\S*)`).exec(t[t.length - 1] ?? ''); return m ? m[1] : undefined; },
    starts() { const f = join(logs, 'starts.txt'); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter((l) => l !== '').map(Number) : []; },
    startsMs() { const f = join(logs, 'starts-ms.txt'); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter((l) => l !== '').map(Number) : []; },
  };
  return w;
}

describe('a chat is sent at once', () => {
  it('chat 0 sends at once after a tap send 5 s earlier, and the floor does not apply', () => {
    const w = world();
    w.lead(`name=${NAME}\n`);
    const t = nowSec();
    w.handled(`${t - 20} ${t - 5}\n`);
    w.setChat(t);
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    const s = w.starts();
    expect(s).toHaveLength(1);
    expect(s[0]!).toBeGreaterThanOrEqual(t + 1);
    expect(s[0]!).toBeLessThanOrEqual(t + 2);
  });

  it('a send under the chat rule writes all three fields', () => {
    const w = world();
    w.lead(`name=${NAME}\n`);
    const t = nowSec();
    w.setChat(t);
    w.run();
    const s = w.starts();
    expect(s).toHaveLength(1);
    // the wake takes its start just before it runs the program, so on a busy machine it may be a second earlier
    const [flagF, startF, chatF] = w.handledText()!.trim().split(' ').map(Number);
    expect(flagF).toBe(t);
    expect(startF).toBe(chatF);
    expect(startF).toBeGreaterThanOrEqual(s[0]! - 1);
    expect(startF).toBeLessThanOrEqual(s[0]!);
  });

  it('a tap send keeps the last chat start in the third field', () => {
    const w = world();
    w.lead(`name=${NAME}\ntap=0\n`);
    const t = nowSec();
    w.handled(`${t - 40} ${t - 30} ${t - 30}\n`);
    w.setTap(t - 2);
    w.run();
    const s = w.starts();
    expect(s).toHaveLength(1);
    // the wake takes its start just before it runs the program, so on a busy machine it may be a second earlier
    const [flagF, startF, chatF] = w.handledText()!.trim().split(' ').map(Number);
    expect(flagF).toBe(t - 2);
    expect(chatF).toBe(t - 30);
    expect(startF).toBeGreaterThanOrEqual(s[0]! - 1);
    expect(startF).toBeLessThanOrEqual(s[0]!);
  });

  it('an old two-field wake-handled reads with a chat start of 0', () => {
    const w = world();
    w.lead(`name=${NAME}\nquiet=0\n`);
    const t = nowSec();
    // the last send was 2 s ago: a chat start read from it would hold a chat for 30 s
    w.handled(`${t - 20} ${t - 2}\n`);
    w.setChat(t);
    w.run();
    const s = w.starts();
    expect(s).toHaveLength(1);
    expect(s[0]!).toBeLessThanOrEqual(t + 2);
  });

  it('burst of three in 16 s sends twice, the second at least 30 s after the first start', async () => {
    const w = world();
    w.lead(`name=${NAME}\n`);
    const t0 = nowSec();
    w.setChat(t0);
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    // the second message comes 5 s in, and its wake waits; the third comes 16 s in, during that wait
    await until(t0 + 5);
    w.setChat(nowSec());
    const second = w.start();
    await until(t0 + 16);
    w.setChat(nowSec());
    expect(await second.done).toBe(0);
    // nothing is owed after that
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    const s = w.startsMs();
    expect(s).toHaveLength(2);
    expect(s[1]! - s[0]!).toBeGreaterThanOrEqual(30);
    expect(w.logLines()).toHaveLength(2);
    // the third message is covered by the second send
    expect(w.handledText()!.split(' ')[0]).toBe(String(Math.floor(statSync(w.flag).mtimeMs / 1000)));
  });

  it('a chat during a tap wait cuts it short', async () => {
    const w = world();
    w.lead(`name=${NAME}\ntap=120\n`);
    const t0 = nowSec();
    w.setTap(t0);
    const run = w.start();
    await until(t0 + 3);
    expect(w.starts()).toHaveLength(0);
    w.setChat(nowSec());
    const at = nowSec();
    expect(await run.done).toBe(0);
    const s = w.starts();
    expect(s).toHaveLength(1);
    expect(s[0]!).toBeLessThanOrEqual(at + 3);
  });

  it('a flag-chat that is a link is read as 0: the chat is a tap, and nothing is sent through it', async () => {
    const w = world();
    w.lead(`name=${NAME}\ntap=120\n`);
    const t = nowSec();
    writeFileSync(join(w.root, 'real-chat'), '');
    utimesSync(join(w.root, 'real-chat'), t, t);
    symlinkSync(join(w.root, 'real-chat'), w.chat);
    w.setTap(t);
    const run = w.start();
    let exited = false;
    void run.done.then(() => { exited = true; });
    await sleep(5000);
    // still waiting on the tap wait, not stopped on the link
    expect(exited).toBe(false);
    run.kill();
    await run.done;
    expect(w.starts()).toHaveLength(0);
  });
});

describe('a tap still batches', () => {
  it('a tap waits the tap wait', () => {
    const w = world();
    w.lead(`name=${NAME}\ntap=3\n`);
    const t = nowSec();
    w.setTap(t);
    w.run();
    const s = w.startsMs();
    expect(s).toHaveLength(1);
    expect(s[0]!).toBeGreaterThanOrEqual(t + 3);
  });

  it('a tap keeps the floor: the send waits until the floor has passed since the last start', () => {
    const w = world({ floor: 8 });
    w.lead(`name=${NAME}\ntap=0\n`);
    const t = nowSec();
    w.handled(`${t - 20} ${t - 5}\n`);
    w.setTap(t);
    w.run();
    const s = w.starts();
    expect(s).toHaveLength(1);
    expect(s[0]!).toBeGreaterThanOrEqual(t - 5 + 8);
    expect(s[0]!).toBeLessThan(t - 5 + 20);
  });

  it('an old flag-chat does not make a later tap a chat: the tap waits the tap wait and the floor', () => {
    const w = world({ floor: 6 });
    w.lead(`name=${NAME}\ntap=3\n`);
    const t = nowSec();
    // a chat 50 s ago, sent; a send 2 s ago; now a tap
    writeFileSync(w.chat, '');
    utimesSync(w.chat, t - 50, t - 50);
    w.handled(`${t - 10} ${t - 2} ${t - 50}\n`);
    w.setTap(t);
    w.run();
    const s = w.starts();
    expect(s).toHaveLength(1);
    expect(s[0]!).toBeGreaterThanOrEqual(t - 2 + 6);
    expect(s[0]!).toBeGreaterThanOrEqual(t + 3);
  });

  it('a chat send is held back by the chat spacing after a chat send', () => {
    const w = world({ spacing: 6 });
    w.lead(`name=${NAME}\n`);
    const t = nowSec();
    w.handled(`${t - 20} ${t - 2} ${t - 2}\n`);
    w.setChat(t);
    w.run();
    const s = w.starts();
    expect(s).toHaveLength(1);
    expect(s[0]!).toBeGreaterThanOrEqual(t - 2 + 6);
  });
});

describe('the lead file', () => {
  it('quiet= reads as the tap wait', () => {
    const w = world();
    w.lead(`name=${NAME}\nquiet=3\n`);
    const t = nowSec();
    w.setTap(t);
    w.run();
    const s = w.startsMs();
    expect(s).toHaveLength(1);
    expect(s[0]!).toBeGreaterThanOrEqual(t + 3);
  });

  it('quiet with tap is refused', () => {
    const w = world();
    w.lead(`name=${NAME}\nquiet=3\ntap=3\n`);
    w.setTap(nowSec() - 10);
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.starts()).toHaveLength(0);
    expect(w.field('lead')).toBe('refused');
  });

  it('four lines are accepted', () => {
    const w = world();
    w.lead(`name=${NAME}\nchat=0\ntap=0\ncap=600\n`);
    w.setTap(nowSec() - 10);
    w.run();
    expect(w.field('lead')).toBe('ok');
    expect(w.starts()).toHaveLength(1);
  });

  it('five lines are refused', () => {
    const w = world();
    w.lead(`name=${NAME}\nchat=0\ntap=0\ncap=600\nquiet=0\n`);
    w.setTap(nowSec() - 10);
    w.run();
    expect(w.field('lead')).toBe('refused');
    expect(w.starts()).toHaveLength(0);
  });

  it.each(['chat=3601', 'tap=3601', 'chat=05', 'tap=-1', 'chat=', 'tap=1x'])('%s is refused', (line) => {
    const w = world();
    w.lead(`name=${NAME}\n${line}\n`);
    w.setTap(nowSec() - 10);
    w.run();
    expect(w.field('lead')).toBe('refused');
    expect(w.starts()).toHaveLength(0);
  });

  it('a repeated chat is refused', () => {
    const w = world();
    w.lead(`name=${NAME}\nchat=1\nchat=2\n`);
    w.setTap(nowSec() - 10);
    w.run();
    expect(w.field('lead')).toBe('refused');
  });
});
