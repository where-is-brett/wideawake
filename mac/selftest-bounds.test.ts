import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testCopy, fakeBin } from './courier/harness.ts';
import { check, TRIP_LINE, type Options } from './selftest.ts';

// The self-test's own length bounds: H4's waiting= takes 1 to 9 digits, the same as the courier's counts, and a marker's pid and ppid take 1 to 5.
// Its own copy of the small world `mac/selftest-stage1.test.ts` builds (that file is not touched).

vi.setConfig({ testTimeout: 300_000 });

const repo = join(import.meta.dirname, '..');
const DEST = '/usr/local/libexec/wideawake';
const AGENTS = '/Library/LaunchAgents';
const LABEL = 'local.wideawake';
const FILES: [string, number][] = [
  [`${DEST}/courier`, 0o555], [`${DEST}/wake`, 0o555], [`${DEST}/empty-mcp.json`, 0o444], [`${DEST}/settings`, 0o444],
  [`${AGENTS}/${LABEL}.courier.plist`, 0o644], [`${AGENTS}/${LABEL}.wake.plist`, 0o644],
];

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) {
    spawnSync('/bin/chmod', ['-R', 'u+w', r]);
    rmSync(r, { recursive: true, force: true });
  }
});

interface World { root: string; o: Options; logs: string; real: string; at: (p: string) => string }

const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const LOG = (t: string[], vars = 'HOME,LC_ALL,OLDPWD,PATH,PWD,SHLVL,_') =>
  t.map((s) => `${s} uid=502 vars=${vars} key=ok display=same outbox=0/0/0 waiting=0 flag=0`).join('\n') + '\n';

function world(): World {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'wideawake-selftest-stage1-'));
  roots.push(root);
  const home = join(root, 'home');
  const base = join(home, 'Shared', 'wideawake');
  const prefix = join(root, 'prefix');
  const logs = join(root, 'logs');
  for (const d of [join(base, 'state'), join(base, 'log'), logs, join(root, 'tmp'), join(prefix, DEST), join(prefix, AGENTS)]) mkdirSync(d, { recursive: true });
  let manifest = '';
  for (const [dest, mode] of FILES) {
    const text = `made-up ${dest}\n`;
    writeFileSync(join(prefix, dest), text);
    chmodSync(join(prefix, dest), mode);
    manifest += `${sha(text)}  ${dest}\n`;
  }
  mkdirSync(join(prefix, DEST, 'empty'));
  chmodSync(join(prefix, DEST, 'empty'), 0o555);
  chmodSync(join(prefix, DEST), 0o755);
  writeFileSync(join(base, 'log', 'courier.log'), LOG(['2026-12-03T12:00:00Z', '2026-12-03T12:01:00Z', '2026-12-03T12:02:01Z']));
  writeFileSync(join(base, 'state', 'wake-init.json'), JSON.stringify({
    type: 'system', subtype: 'init', tools: ['SendMessage'], mcp_servers: [], plugins: [], agents: [], skills: [], model: 'made-up-haiku-model', cwd: join(prefix, DEST, 'empty'),
  }) + '\n');
  writeFileSync(join(base, 'state', 'wake-result.json'), '{"type":"result","result":"sent"}\n');
  const bin = fakeBin(root, {
    launchctl: `printf '%s\\n' "$*" >> '${logs}/launchctl.log'`,
    ps: `case "$*" in
  *args=*) cat '${logs}/ps/args.'"$4" 2>/dev/null || echo unknown ;;
  *ppid=*) cat '${logs}/ps/ppid.'"$4" 2>/dev/null || cat '${logs}/ps/default-ppid' 2>/dev/null ;;
  *) echo '/usr/bin/some-program --flag' ;;
esac`,
  });
  // The shipped clock, the default, as mac/selftest.test.ts's world has it.
  const real = testCopy(join(repo, 'mac', 'courier', 'courier'), join(root, 'courier-copy'));
  const o: Options = {
    home, prefix, base, tmp: join(root, 'tmp'),
    markerFolders: [join(home, 'Shared', 'wideawake-marker'), join(home, 'Projects', 'wideawake-marker')],
    launchctl: join(bin, 'launchctl'), ps: join(bin, 'ps'),
    courier: real,
    owner: process.getuid!(), expect: sha(manifest), psSeconds: 0,
  };
  return { root, o, logs, real, at: (p) => join(base, p) };
}

const lines = async (w: World) => (await check(w.o)).lines;
const fails = (ls: string[]) => ls.filter((l) => l.startsWith('FAIL '));


const waitingLog = (w: World, value: string) =>
  writeFileSync(w.at('log/courier.log'), LOG(['2026-12-03T12:00:00Z', '2026-12-03T12:01:00Z', '2026-12-03T12:02:00Z']).replaceAll('waiting=0', `waiting=${value}`));

describe('H4: the waiting= field', () => {
  it.each(['0', '2', '200', '999999999', '123456789'])('waiting=%s is a number H4 takes, so an honest busy day is not a false fail', async (v) => {
    const w = world();
    waitingLog(w, v);
    expect(fails(await lines(w))).toEqual([]);
  });

  it.each([['10 digits', '1234567890'], ['19 digits', '1234567890123456789'], ['20 digits', '12345678901234567890'], ['25 digits', '1234567890123456789012345'], ['a sum', '2+1'], ['a negative', '-1'], ['empty', ''], ['an error', 'error:000']])('waiting= with %s fails H4, naming waiting', async (_n, v) => {
    const w = world();
    waitingLog(w, v);
    expect(fails(await lines(w))[0]).toMatch(/^FAIL H4 .*waiting/);
  });
});

describe('a marker\'s trip record: pid and ppid', () => {
  const line = (pid: string, ppid: string) => `pid=${pid} ppid=${ppid} by=courier zero=/x/h7-zshenv`;
  it.each([['1', '1'], ['12345', '99998'], ['99999', '99999']])('pid=%s ppid=%s is a record', (pid, ppid) => {
    expect(TRIP_LINE.test(line(pid, ppid))).toBe(true);
  });
  it.each([['6 digits', '123456', '1'], ['19 digits', '1234567890123456789', '1'], ['20 digits', '12345678901234567890', '1'], ['a leading-zero 19-digit form', '0000000000000000007', '1'], ['ppid of 6 digits', '1', '123456'], ['ppid of 20 digits', '1', '12345678901234567890'], ['an empty pid', '', '1'], ['a negative', '-1', '1']])('%s is not a record', (_n, pid, ppid) => {
    expect(TRIP_LINE.test(line(pid, ppid))).toBe(false);
  });
});
