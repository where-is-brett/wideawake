import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { listLines, listWorld } from './list-world.ts';
import type { ListWorld } from './list-world.ts';
import { runZsh } from './harness.ts';

// The wake in the list form: each dashboard project of the machine list is woken for its own lead, from its own folders, and the machine's
// own folder holds only one line a run. The fake program below records each call; nothing here reaches a network or a real session.

const MCP = join(import.meta.dirname, 'empty-mcp.json');
const SENTENCE = 'the dashboard has something waiting';
const PAST_A = 1_700_000_000;
const PAST_B = 1_700_000_100;

const promptFor = (name: string) => `Send the session named "${name}" exactly this message and nothing else: ${SENTENCE}. Call SendMessage once. If it is refused, or the name matches more than one session, stop: do not retry and do not pick a session.`;

// Logs the prompt of each call on one line of calls.log, then runs a hook for the name when there is one (`hook.<name with - for blanks>.sh`).
const FAKE_CLAUDE = (logs: string) => `#!/bin/sh
logs='${logs}'
printf '%s\\n' "$2" >> "$logs/calls.log"
name=$(printf '%s' "$2" | sed 's/^Send the session named "\\([^"]*\\)".*$/\\1/' | tr ' ' '-')
[ ! -f "$logs/hook.$name.sh" ] || sh "$logs/hook.$name.sh"
printf '%s\\n' '{"type":"system","subtype":"init","n":1}'
printf '%s\\n' '{"type":"result","n":3}'
exit 0
`;

interface Handles {
  w: ListWorld;
  logs: string;
  calls: () => string[];
  run: () => { code: number; out: string; err: string };
  spool: (id: string) => string;
  state: (id: string) => string;
  lead: (id: string, text: string) => void;
  flag: (id: string, at?: number) => string;
  handled: (id: string) => string | null;
  projectLog: (id: string) => string;
}

function wakeWorld(o: Parameters<typeof listWorld>[0] = {}): Handles {
  const w = listWorld({ projects: [{ id: 'alpha' }, { id: 'beta' }], ...o });
  const logs = join(w.root, 'wake-logs');
  mkdirSync(logs, { recursive: true });
  const bin = dirname(w.wakeCopy);
  mkdirSync(join(bin, 'empty'), { recursive: true });
  copyFileSync(MCP, join(bin, 'empty-mcp.json'));
  mkdirSync(join(w.home, '.local', 'bin'), { recursive: true });
  const claude = join(w.home, '.local', 'bin', 'claude');
  writeFileSync(claude, FAKE_CLAUDE(logs));
  chmodSync(claude, 0o755);
  const spool = (id: string) => join(w.spoolOf(id), 'spool');
  const state = (id: string) => join(w.spoolOf(id), 'state');
  return {
    w,
    logs,
    calls: () => (existsSync(join(logs, 'calls.log')) ? readFileSync(join(logs, 'calls.log'), 'utf8').split('\n').filter((l) => l !== '') : []),
    run: () => runZsh(w.wakeCopy, [], { path: '/usr/bin:/bin', home: w.home, cwd: w.root }),
    spool,
    state,
    // a lead file with no wait, so a send is due as soon as the flag is there
    lead: (id, text) => writeFileSync(join(spool(id), 'lead'), text),
    flag: (id, at) => {
      const f = join(spool(id), 'flag');
      writeFileSync(f, '');
      if (at !== undefined) utimesSync(f, at, at);
      return f;
    },
    handled: (id) => (existsSync(join(state(id), 'wake-handled')) ? readFileSync(join(state(id), 'wake-handled'), 'utf8') : null),
    projectLog: (id) => (existsSync(join(w.spoolOf(id), 'log', 'wake.log')) ? readFileSync(join(w.spoolOf(id), 'log', 'wake.log'), 'utf8') : ''),
  };
}

const leadText = (name: string) => `name=${name}\ntap=0\ncap=0\n`;

describe('the wake in the list form', () => {
  it('each project with work wakes its own lead', () => {
    const h = wakeWorld();
    h.lead('alpha', leadText('Lead A'));
    h.lead('beta', leadText('Lead B'));
    h.flag('alpha', PAST_A);
    h.flag('beta', PAST_B);
    const r = h.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect([...h.calls()].sort()).toEqual([promptFor('Lead A'), promptFor('Lead B')]);
    expect(h.handled('alpha')).toMatch(new RegExp(`^${PAST_A} \\d+\\n$`));
    expect(h.handled('beta')).toMatch(new RegExp(`^${PAST_B} \\d+\\n$`));
    // each project's own log holds its own line
    expect(h.projectLog('alpha').split('\n').filter((l) => l !== '')).toHaveLength(1);
    expect(h.projectLog('beta').split('\n').filter((l) => l !== '')).toHaveLength(1);
  });

  it('a project with no new work is not woken', () => {
    const h = wakeWorld();
    h.lead('alpha', leadText('Lead A'));
    h.lead('beta', leadText('Lead B'));
    h.flag('alpha', PAST_A);
    expect(h.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(h.calls()).toEqual([promptFor('Lead A')]);
    expect(h.handled('beta')).toBeNull();
  });

  it('a bad lead file stops only its project', () => {
    const h = wakeWorld();
    h.lead('alpha', leadText('Lead A'));
    h.lead('beta', 'name=Lead_B\n');
    h.flag('alpha', PAST_A);
    h.flag('beta', PAST_B);
    expect(h.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(h.calls()).toEqual([promptFor('Lead A')]);
    expect(h.projectLog('beta')).toMatch(/ lead=refused run=skipped /);
    expect(h.handled('beta')).toBeNull();
    expect(h.handled('alpha')).toMatch(new RegExp(`^${PAST_A} `));
  });

  it('a latch is per project', () => {
    const h = wakeWorld();
    h.lead('alpha', leadText('Lead A'));
    h.lead('beta', leadText('Lead B'));
    h.flag('alpha', PAST_A);
    h.flag('beta', PAST_B);
    // beta's latch holds the identity of the lead file it refused: its inode and modification seconds
    const st = statSync(join(h.spool('beta'), 'lead'));
    writeFileSync(join(h.state('beta'), 'wake-mismatch'), `${st.ino} ${Math.floor(st.mtimeMs / 1000)}\n`);
    expect(h.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(h.calls()).toEqual([promptFor('Lead A')]);
    expect(h.projectLog('beta')).toMatch(/ lead=held /);
    expect(h.handled('beta')).toBeNull();
    expect(h.handled('alpha')).not.toBeNull();
  });

  it("work that lands while another project's child runs is taken by a restart of its own project in the same run", { timeout: 60_000 }, () => {
    const h = wakeWorld();
    h.lead('alpha', leadText('Lead A'));
    h.lead('beta', leadText('Lead B'));
    h.flag('alpha', PAST_A);
    // beta has no flag when the pass starts: its child ends at once. Alpha's child is still running two seconds later, and then writes
    // beta's flag, so only a later pass can see it.
    writeFileSync(join(h.logs, 'hook.Lead-A.sh'), `sleep 2\n: > '${join(h.spool('beta'), 'flag')}'\n`);
    expect(h.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(h.calls().sort()).toEqual([promptFor('Lead A'), promptFor('Lead B')]);
    expect(h.handled('beta')).not.toBeNull();
  });

  it('the machine line', () => {
    const h = wakeWorld();
    h.lead('alpha', leadText('Lead A'));
    h.lead('beta', leadText('Lead B'));
    h.flag('alpha', PAST_A);
    h.flag('beta', PAST_B);
    h.run();
    const lines = h.w.machineLog('wake.log').split('\n').filter((l) => l !== '');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ uid=\d+ list=ok projects=2 skipped=none$/);
  });

  it('a refused list gives the machine line list=refused projects=0 skipped=none, with no path', () => {
    const h = wakeWorld({ lines: (p) => [...listLines(p, [{ id: 'alpha' }, { id: 'beta' }]), 'mystery=1'], folders: false });
    expect(h.run()).toMatchObject({ code: 0, out: '', err: '' });
    const lines = h.w.machineLog('wake.log').split('\n').filter((l) => l !== '');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ uid=\d+ list=refused projects=0 skipped=none$/);
    expect(lines[0]).not.toContain('/');
    expect(h.calls()).toEqual([]);
  });

  it('a skipped project is named with its reason in the machine line, with no path', () => {
    const h = wakeWorld({ projects: [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma', site: false }] });
    h.lead('alpha', leadText('Lead A'));
    h.flag('alpha', PAST_A);
    expect(h.run()).toMatchObject({ code: 0, out: '', err: '' });
    const lines = h.w.machineLog('wake.log').split('\n').filter((l) => l !== '');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ uid=\d+ list=ok projects=2 skipped=gamma:half$/);
    expect(lines[0]).not.toContain('/');
    expect(h.calls()).toEqual([promptFor('Lead A')]);
  });

  it('the single form writes no machine line', () => {
    const h = wakeWorld({
      settings: (p) => [`uid=${process.getuid!()}`, `user=${p.user}`, `home=${p.home}`, `base=${p.base}`, 'host=dashboard.example.test', `claude=${p.home}/.local/bin/claude`],
    });
    // today's folders: the lead and the flag sit in the base's own spool
    writeFileSync(join(h.w.base, 'spool', 'lead'), leadText('Lead S'));
    writeFileSync(join(h.w.base, 'spool', 'flag'), '');
    h.lead('alpha', leadText('Lead A'));
    h.flag('alpha', PAST_A);
    expect(h.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(h.calls()).toEqual([promptFor('Lead S')]);
    const lines = h.w.machineLog('wake.log').split('\n').filter((l) => l !== '');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/ uid=\d+ lead=ok sent=\S+ waited=\d+ run=\d+ seconds=\d+$/);
    expect(lines[0]).not.toContain('list=');
    // no project's folder is touched
    expect(h.projectLog('alpha')).toBe('');
    expect(h.projectLog('beta')).toBe('');
    expect(h.handled('alpha')).toBeNull();
  });
});

describe('one busy project does not hold up another', () => {
  // Each hook appends its mark to order.log, so the order of the sends and of a hook's end shows.
  const order = (h: Handles): string[] => (existsSync(join(h.logs, 'order.log')) ? readFileSync(join(h.logs, 'order.log'), 'utf8').split('\n').filter((l) => l !== '') : []);
  const hook = (h: Handles, name: string, text: string) => writeFileSync(join(h.logs, `hook.${name}.sh`), text);

  it("beta's first send does not wait for alpha's slow one", { timeout: 60_000 }, () => {
    const h = wakeWorld();
    h.lead('alpha', leadText('Lead A'));
    h.lead('beta', leadText('Lead B'));
    h.flag('alpha', PAST_A);
    h.flag('beta', PAST_B);
    hook(h, 'Lead-A', `sleep 5\necho A-end >> '${join(h.logs, 'order.log')}'\n`);
    hook(h, 'Lead-B', `echo B >> '${join(h.logs, 'order.log')}'\n`);
    expect(h.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(order(h)).toEqual(['B', 'A-end']);
  });

  it("beta's late flag, landing after beta's first child ended, is woken while alpha is still busy", { timeout: 60_000 }, () => {
    const h = wakeWorld();
    h.lead('alpha', leadText('Lead A'));
    h.lead('beta', leadText('Lead B'));
    h.flag('alpha', PAST_A);
    // beta has no flag when its first child starts, so that child ends at once; alpha's slow send writes beta's flag two seconds in.
    hook(h, 'Lead-A', `sleep 2\n: > '${join(h.spool('beta'), 'flag')}'\nsleep 6\necho A-end >> '${join(h.logs, 'order.log')}'\n`);
    hook(h, 'Lead-B', `echo B >> '${join(h.logs, 'order.log')}'\n`);
    expect(h.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(order(h)).toEqual(['B', 'A-end']);
    expect(h.calls().sort()).toEqual([promptFor('Lead A'), promptFor('Lead B')]);
  });

  it('a project that stays pending, its wake-handled not writable, runs at most twice, whatever another project does', { timeout: 90_000 }, () => {
    const h = wakeWorld();
    for (const [id, name, at] of [['alpha', 'Lead A', PAST_A], ['beta', 'Lead B', PAST_B]] as const) {
      h.lead(id, leadText(name));
      h.flag(id, at);
      // read as "nothing handled yet", and never written: each run of the project stays pending after its send
      const f = join(h.state(id), 'wake-handled');
      writeFileSync(f, '0 0\n');
      chmodSync(f, 0o400);
    }
    // beta's every send makes its flag newer, a second on, so a run that restarts on any new flag time keeps going
    hook(h, 'Lead-B', `sleep 1\ntouch '${join(h.spool('beta'), 'flag')}'\n`);
    expect(h.run()).toMatchObject({ code: 0, out: '', err: '' });
    const calls = h.calls();
    expect(calls.filter((c) => c === promptFor('Lead A'))).toHaveLength(2);
    expect(calls.filter((c) => c === promptFor('Lead B'))).toHaveLength(2);
    expect(h.w.machineLog('wake.log').split('\n').filter((l) => l !== '')).toHaveLength(1);
  });
});

describe('two spools that are one folder are both skipped by the wake', () => {
  it('spools differing only in letter case are overlap, and nothing is written in the folder', () => {
    const h = wakeWorld({ lines: (p) => listLines(p, [{ id: 'alpha' }, { id: 'beta', spool: `${p.home}/ALPHA-SPOOL` }]) });
    h.lead('alpha', leadText('Lead A'));
    h.flag('alpha', PAST_A);
    expect(h.w.checkWake().lines).toEqual(['run alpha', 'run beta']);
    const before = readdirSync(h.w.spoolOf('alpha'), { recursive: true }).sort();
    expect(h.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(h.w.machineLog('wake.log').trimEnd()).toMatch(/^\S+ uid=\d+ list=ok projects=0 skipped=alpha:overlap,beta:overlap$/);
    expect(h.calls()).toEqual([]);
    expect(readdirSync(h.w.spoolOf('alpha'), { recursive: true }).sort()).toEqual(before);
    expect(h.projectLog('alpha')).toBe('');
    expect(h.handled('alpha')).toBeNull();
  });

  it("a spool reached through a linked middle folder into another project's spool is overlap, and nothing is written in the other's folders", () => {
    const h = wakeWorld({ lines: (p) => listLines(p, [{ id: 'alpha' }, { id: 'beta', spool: `${p.home}/via/beta` }]) });
    rmSync(join(h.w.home, 'via'), { recursive: true, force: true });
    symlinkSync(h.w.spoolOf('alpha'), join(h.w.home, 'via'));
    h.lead('alpha', leadText('Lead A'));
    h.flag('alpha', PAST_A);
    expect(h.w.checkWake().lines).toEqual(['run alpha', 'run beta']);
    const before = readdirSync(h.w.spoolOf('alpha'), { recursive: true }).sort();
    expect(h.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(h.w.machineLog('wake.log').trimEnd()).toMatch(/^\S+ uid=\d+ list=ok projects=0 skipped=alpha:overlap,beta:overlap$/);
    expect(h.calls()).toEqual([]);
    expect(readdirSync(h.w.spoolOf('alpha'), { recursive: true }).sort()).toEqual(before);
    expect(existsSync(join(h.w.spoolOf('alpha'), 'beta'))).toBe(false);
  });
});
