import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runZsh } from './harness.ts';

// The chat spacing adds a second whole second as margin against spawn-delay differences: a chat send's own start
// is at least CHAT_SPACING + 2 seconds after the last chat start the wake had recorded. Made-up names throughout.
// The test copy takes its own value for the line `readonly CHAT_SPACING=30`, as wake-chat.test.ts does.

vi.setConfig({ testTimeout: 90_000 });

const script = join(import.meta.dirname, 'wake');
const MCP = join(import.meta.dirname, 'empty-mcp.json');
const SPACING_LINE = 'readonly CHAT_SPACING=30';
const NAME = 'Example lead';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

// Every run appends the epoch second it started to starts.txt.
const FAKE_CLAUDE = (logs: string) => `#!/bin/sh
logs='${logs}'
date +%s >> "$logs/starts.txt"
printf '%s\\n' '{"type":"system","subtype":"init","n":1}'
printf '%s\\n' '{"type":"assistant","n":2}'
printf '%s\\n' '{"type":"result","n":3}'
exit 0
`;

const nowSec = () => Math.floor(Date.now() / 1000);

function world(spacing: number) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wideawake-wake-margin-')));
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
  if (text.split('\n').filter((l) => l === SPACING_LINE).length !== 1) throw new Error('the chat spacing line is not in the wake');
  text = text.replace(SPACING_LINE, `readonly CHAT_SPACING=${spacing}`);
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
  return {
    lead(t: string) { writeFileSync(join(base, 'spool', 'lead'), t); },
    /** A chat flag, as the courier writes it: flag-chat first, then flag, both at `sec`. */
    setChat(sec: number) {
      writeFileSync(chat, ''); utimesSync(chat, sec, sec);
      writeFileSync(flag, ''); utimesSync(flag, sec, sec);
    },
    handled(t: string) { writeFileSync(join(base, 'state', 'wake-handled'), t, { mode: 0o600 }); },
    run() { return runZsh(copy, [], { path: '/usr/bin:/bin', home, cwd: root }); },
    starts() { const f = join(logs, 'starts.txt'); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter((l) => l !== '').map(Number) : []; },
  };
}

describe('the chat spacing margin', () => {
  it('a chat send starts at least the spacing plus two seconds after the last chat start', () => {
    const w = world(6);
    w.lead(`name=${NAME}\n`);
    // begin just after a second starts, so the wake's start is within a second of the whole second it is due at:
    // a send due at t + 5 starts in t + 5, one due at t + 6 starts in t + 6. Under load the +1 wake could also
    // land at t + 6, so the red side is only shown at a light load; the green side holds at any load.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1050 - (Date.now() % 1000));
    const t = nowSec();
    w.handled(`${t - 20} ${t - 2} ${t - 2}\n`);
    w.setChat(t);
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    const s = w.starts();
    expect(s).toHaveLength(1);
    expect(s[0]!).toBeGreaterThanOrEqual(t - 2 + 6 + 2);
  });
});
