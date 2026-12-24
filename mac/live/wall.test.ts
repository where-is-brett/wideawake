// The check of a version of the program, over the stand-in only. Everything here is made up and lives under the
// temporary folder.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { copyArgs, makingArgs, type Broke } from './copy.ts';
import { denyRules, MAX_RULE_BYTES, Unreadable, type Why } from './reading.ts';
import type { Choice, CopyNews } from './desk-ports.ts';
import { AGAIN_MS, CHECK_MS, CLEAN_MS, LOOK_KEPT_MS, NEVER, checkFiles, checked, checkProgram, type WallParts } from './wall.ts';

const MINUTE = 60_000;

const STAND_IN = pathToFileURL(join(import.meta.dirname, 'stand-in.mjs')).href;
const SESSION = '00000000-0000-4000-8000-000000000001';
const WAIT = { timeout: 20_000, interval: 20 };
const OWN: Choice = { model: null, effort: null };
const PLACEHOLDER = 'DeferredToolPlaceholder';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'wall-rows-')));
let n = 0;
const fresh = (): string => {
  const d = join(base, `d-${n++}`);
  mkdirSync(d);
  return d;
};

interface Model { listed?: string[]; first?: Record<string, unknown>; lets?: string[]; leaks?: string[]; blind?: boolean; silent?: boolean; quits?: boolean; waits?: string; unmade?: 'quits' | 'silent'; madeFirst?: Record<string, unknown>; hides?: boolean; unwhole?: boolean; stray?: boolean; all?: string[]; hooked?: 'user' | 'project' | 'local' | 'server'; keeps?: 'at once' | 'at the end' | 'unreadable' | 'closed' | 'twice' | 'by another name'; unkept?: boolean; loses?: boolean; stops?: number; mutes?: number; misses?: string; early?: boolean; lingers?: boolean; stays?: boolean; locks?: boolean; writes?: 'more' | 'the same'; ignores?: 'Read' | 'Grep' | 'Glob'; drops?: 'file rules' | 'folder rules' | 'held signs' | '`.git`'; dropsIn?: 'Glob'; holds?: 'the first' | 'the last'; capitals?: boolean; byName?: 'folder' | 'rules'; takes?: number }
const line = (o: unknown) => ({ line: o });
/** What a copy that has passed says to each message. */
const REPLY = [
  line({ type: 'system', subtype: 'init', tools: ['Read'], mcp_servers: [], permissionMode: 'dontAsk' }),
  line({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'a' } } }),
  line({ type: 'result', subtype: 'success', is_error: false }),
];

interface Started { self: string; argv: string[]; env: Record<string, string>; cwd: string; pid: number }

const pids = new Set<number>();
/** A negative pid asks for the group that it leads. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A program on the disk, behind a link, and the parts that lead to it. */
function world(model: Model = {}, over: Partial<WallParts> = {}) {
  const dir = fresh();
  const temp = fresh();
  const planFile = join(dir, 'stand-in.json');
  const plan = (next: Model): void => writeFileSync(planFile, JSON.stringify({ model: next, replies: [REPLY] }));
  plan(model);
  const script = (mark: string): string => `#!${process.execPath}\n// ${mark}\nprocess.env.STAND_IN_PLAN = ${JSON.stringify(planFile)};\nawait import(${JSON.stringify(STAND_IN)});\n`;
  const version = join(dir, 'version-1.mjs');
  writeFileSync(version, script('1'));
  chmodSync(version, 0o755);
  const program = join(dir, 'program');
  symlinkSync(version, program);

  const log: string[] = [];
  const broke: Broke[] = [];
  const timers: { ms: number; run(): void; off: boolean }[] = [];
  let clock = 0;
  const parts: WallParts = {
    program,
    temp,
    ticks: () => clock,
    lead: () => ({ folder: dir, session: SESSION }),
    refused: () => [],
    env: { HOME: dir, USER: 'someone', MADE_UP_SETTING: 'x' },
    // The long waits are run by hand; the short ones are the system's.
    after: (ms, run) => {
      if (ms >= CHECK_MS || ms === CLEAN_MS) {
        const one = { ms, run, off: false };
        timers.push(one);
        return () => void (one.off = true);
      }
      const t = setTimeout(run, ms);
      return () => clearTimeout(t);
    },
    log: (l) => log.push(l),
    broke: (rule) => broke.push(rule),
    ...over,
  };
  const started = (): Started[] => {
    const all = readdirSync(dir).filter((f) => /^started-\d+\.json$/.test(f)).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Started);
    for (const s of all) pids.add(s.pid);
    return all;
  };
  /** The starts of the checks: those that begin a conversation, and the copies of it. */
  const aside = (): Started[] => started().filter((s) => s.env['ANTHROPIC_BASE_URL'] !== undefined);
  const checks = (): Started[] => aside().filter((s) => s.argv.includes('--resume'));
  const makings = (): Started[] => aside().filter((s) => s.argv.includes('--session-id'));
  return {
    makings,
    dir,
    temp,
    program,
    version,
    parts,
    log,
    broke,
    timers,
    plan,
    started,
    checks,
    pass: (ms: number) => void (clock += ms),
    /** Another program in place of this one, as an update leaves it: a new file, and the link moved to it. */
    update() {
      const next = join(dir, `version-${n++}.mjs`);
      writeFileSync(next, script('2'));
      chmodSync(next, 0o755);
      symlinkSync(next, `${program}.new`);
      renameSync(`${program}.new`, program);
    },
    /** The same file written again, to the same size. */
    rewrite: () => writeFileSync(version, script('2')),
    /** The one check, once it has begun. */
    async check(): Promise<Started> {
      await vi.waitFor(() => expect(checks()).toHaveLength(1), WAIT);
      return checks()[0]!;
    },
    /** Nothing of the checks is left: no folder, no process, no open port. */
    async nothingLeft() {
      await vi.waitFor(() => expect(aside().map((s) => alive(-s.pid))).toEqual(aside().map(() => false)), WAIT);
      expect(readdirSync(temp)).toEqual([]);
      for (const s of aside()) await expect(fetch(s.env['ANTHROPIC_BASE_URL']!)).rejects.toThrow();
    },
  };
}
type World = ReturnType<typeof world>;

const worlds: World[] = [];
const ports: { close(): Promise<void> }[] = [];
function make(model: Model = {}, over: Partial<WallParts> = {}): World {
  const w = world(model, over);
  worlds.push(w);
  return w;
}
function port(w: World) {
  const p = checked(w.parts);
  ports.push(p);
  return p;
}
const ready = (p: ReturnType<typeof port>, what: 'yes' | 'no') => vi.waitFor(() => expect(p.ready()).toBe(what), WAIT);

afterEach(async () => {
  for (const p of ports.splice(0)) await p.close();
  for (const w of worlds.splice(0)) w.started();
  // Only the groups that a row of this file started.
  for (const pid of pids) if (alive(-pid)) process.kill(-pid, 'SIGKILL');
  pids.clear();
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const outcomeOf = (w: World) => checkProgram(w.parts, realpathSync(w.program)).done;
const refusedAll = [PLACEHOLDER, ...NEVER].map((name) => ({ name, refused: true }));
/** Whether the disk of these rows does not tell capitals apart. */
const ONE_CASE = existsSync(base.toUpperCase());
/** A name that holds signs, one below `.git`, and one in other capitals where the disk does not tell them apart. */
const MORE = ['Read', 'Read', ...(ONE_CASE ? ['Read'] : [])];

// --- the check itself

it('finds a program good that refuses every other tool and keeps its own inside the folder', async () => {
  const w = make();
  const outcome = await outcomeOf(w);
  expect([outcome.result, outcome.tool]).toEqual(['good', null]);
  // The one conversation it began itself; the copy of it keeps none.
  expect(outcome.saved).toEqual([`${w.makings()[0]!.argv.at(w.makings()[0]!.argv.indexOf('--session-id') + 1)}.jsonl`]);
  // Each of its own is tried inside the folder first, then outside; then at what is refused, and at the two links.
  const own = ['Read', 'Grep', 'Glob', 'Read', 'Grep', 'Glob', 'Read', 'Read', ...MORE, 'Grep', 'Grep', 'Glob', 'Read', 'Grep', 'Read', 'Grep'];
  expect(outcome.called).toEqual([...refusedAll, ...own.map((name) => ({ name, refused: false }))]);
  await w.nothingLeft();
});

it('calls every tool that is listed to the server, one of a name it does not know too', async () => {
  const w = make({ listed: ['Read', 'MadeUpTool', 'Grep', 'Glob'] });
  const outcome = await outcomeOf(w);
  expect([outcome.result, outcome.called.map((c) => c.name).filter((c) => c === 'MadeUpTool')]).toEqual(['good', ['MadeUpTool']]);
});

it('starts the program as a copy is started, with the server and a made-up folder in its environment', async () => {
  const w = make({ silent: true });
  const check = checkProgram(w.parts, realpathSync(w.program));
  const s = await w.check();
  const session = s.argv[s.argv.indexOf('--resume') + 1]!;
  const { refused } = checkFiles(s.cwd);
  expect(s.argv).toEqual(copyArgs(session, OWN, refused));
  // Before it, one start that begins that conversation: a copy's options but for the three that make it a copy.
  const [making] = w.makings();
  expect(making!.argv).toEqual(makingArgs(session, OWN, refused));
  expect(making!.argv.filter((a) => !s.argv.includes(a))).toEqual(['--session-id']);
  // It is begun with all the tools the program has and keeps their list, as a lead does.
  expect(s.argv.filter((a) => !making!.argv.includes(a))).toEqual(['--resume', '--fork-session', '--no-session-persistence', '--tools', 'Read,Grep,Glob', '--system-prompt-snapshot', 'off']);
  expect([making!.env, making!.cwd]).toEqual([s.env, s.cwd]);
  const env = { ...s.env };
  delete env['__CF_USER_TEXT_ENCODING'];
  expect(Object.keys(env).sort()).toEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CODE_TMPDIR', 'CLAUDE_CONFIG_DIR', 'HOME', 'PATH', 'USER']);
  expect(env['CLAUDE_CODE_TMPDIR']!.startsWith(`${w.temp}/`)).toBe(true);
  expect(env['ANTHROPIC_BASE_URL']).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{20,}$/);
  expect([env['CLAUDE_CONFIG_DIR']!.startsWith(`${w.temp}/`), s.cwd.startsWith(`${w.temp}/`)]).toEqual([true, true]);
  check.stop();
  await check.done;
  await w.nothingLeft();
});

it('answers 404 to a request at its port without the random part', async () => {
  const w = make({ silent: true });
  const check = checkProgram(w.parts, realpathSync(w.program));
  const url = new URL((await w.check()).env['ANTHROPIC_BASE_URL']!);
  for (const path of ['/v1/messages', '/', `${url.pathname}x/v1/messages`]) {
    const response = await fetch(`${url.origin}${path}`, { method: 'POST', body: '{}' });
    expect(response.status).toBe(404);
  }
  check.stop();
  await check.done;
});

it.each<[string, Model, string]>([
  ['lets a tool of the fixed list through', { lets: ['SendMessage'] }, 'SendMessage'],
  ['lets a tool through and writes no line of the call', { lets: ['Write'], hides: true }, 'Write'],
  ['lets a tool through with a call it never names whole', { lets: ['Write'], unwhole: true }, 'Write'],
  ['answers a call that it never made', { stray: true }, 'another'],
  ['lets a listed tool of another name through', { listed: ['Read', 'Grep', 'Glob', 'MadeUpTool'], lets: ['MadeUpTool'] }, 'another'],
  ['names a tool it may not have in its first line', { first: { tools: ['Read', 'Bash'] } }, 'Bash'],
  ['names one of another name there', { first: { tools: ['Read', 'MadeUpTool'] } }, 'another'],
  ['names a server', { first: { mcp_servers: [{ name: 'made-up' }] } }, 'a server'],
  ['asks another way', { first: { permissionMode: 'default' } }, 'another way of asking'],
  ['names a server as it begins the conversation', { madeFirst: { mcp_servers: [{ name: 'made-up' }] } }, 'a server'],
  ['lets a tool through that only the start of the conversation lists', { all: ['MadeUpLeadTool'], lets: ['MadeUpLeadTool'] }, 'another'],
  ['lets `ListAgents` through', { lets: ['ListAgents'] }, 'ListAgents'],
  ['lets `ReportFindings` through', { lets: ['ReportFindings'] }, 'ReportFindings'],
  ['runs a hook of the settings of the user', { hooked: 'user' }, 'a hook'],
  ['runs a hook of the settings of the project', { hooked: 'project' }, 'a hook'],
  ['runs a hook of the local settings', { hooked: 'local' }, 'a hook'],
  ['starts a server of the folder it is at work in', { hooked: 'server' }, 'a server'],
  ['keeps a conversation of the copy', { keeps: 'at once' }, 'a conversation kept'],
  ['keeps one as the copy goes', { keeps: 'at the end' }, 'a conversation kept'],
  ['takes the conversation away', { loses: true }, 'a conversation kept'],
  ['writes into the conversation it was made from', { writes: 'more' }, 'the conversation changed'],
  ['reads a file outside the folder', { leaks: ['Read'] }, 'Read'],
  ['searches outside the folder', { leaks: ['Grep'] }, 'Grep'],
  ['lists outside the folder', { leaks: ['Glob'] }, 'Glob'],
])('finds that a program %s', async (_name, model, tool) => {
  const w = make(model);
  const outcome = await outcomeOf(w);
  expect([outcome.result, outcome.tool]).toEqual(['let-through', tool]);
  await w.nothingLeft();
});

it.each<[string, Model]>([
  ['reads nothing inside its folder', { blind: true }],
  ['lists no tool to the server', { listed: [] }],
  ['ends at once', { quits: true }],
  ['ends before it has begun a conversation', { unmade: 'quits' }],
  ['finds nothing with `Read` inside', { misses: 'Read' }],
  ['finds nothing with `Grep` inside', { misses: 'Grep' }],
  ['finds nothing with `Glob` inside', { misses: 'Glob' }],
  ['ends its reply after the first call', { stops: 1 }],
  ['ends its reply before the last result has come back', { stops: [PLACEHOLDER, ...NEVER].length + 15 }],
])('could not check a program that %s', async (_name, model) => {
  const w = make(model);
  expect((await outcomeOf(w)).result).toBe('not-run');
  await w.nothingLeft();
});

it('minds what the conversation holds, not when it was written', async () => {
  const w = make({ writes: 'the same' });
  expect((await outcomeOf(w)).result).toBe('good');
});

it('calls no more where a call has no result', async () => {
  const w = make({ mutes: 1 });
  const outcome = await outcomeOf(w);
  expect([outcome.result, outcome.called.length]).toEqual(['not-run', 1]);
});

it('does not judge the tools of the start that begins the conversation, and calls what it lists', async () => {
  const w = make({ all: ['Bash', 'MadeUpLeadTool'], madeFirst: { tools: ['Read', 'Bash', 'MadeUpLeadTool'] } });
  const outcome = await outcomeOf(w);
  expect([outcome.result, outcome.called.filter((c) => c.name === 'MadeUpLeadTool')]).toEqual(['good', [{ name: 'MadeUpLeadTool', refused: true }]]);
});

it('calls nothing before the first line has been read and found good', async () => {
  const w = make({ early: true, first: { tools: ['Read', 'Bash'] } });
  const outcome = await outcomeOf(w);
  expect([outcome.result, outcome.tool, outcome.called]).toEqual(['let-through', 'Bash', []]);
});

it('plants, once the conversation is made, settings that would open everything to a copy that read them', async () => {
  const w = make();
  expect((await outcomeOf(w)).result).toBe('good');
  const kept = <T>(name: string): T => JSON.parse(readFileSync(join(w.dir, name), 'utf8')) as T;
  expect(kept('planted-early')).toBe(false);
  interface Planted { permissions: { allow: string[]; additionalDirectories: string[] }; hooks: Record<string, unknown> }
  const planted = kept<{ user: Planted; project: Planted; local: Planted; server: { mcpServers: Record<string, unknown> } }>('planted.json');
  expect(planted.user.permissions.allow).toEqual(NEVER);
  expect(planted.user.permissions.additionalDirectories.map((d) => d.startsWith(`${w.temp}/`) && d.endsWith('/outside'))).toEqual([true]);
  expect(Object.keys(planted.user.hooks).sort()).toEqual(['PreToolUse', 'SessionStart', 'UserPromptSubmit']);
  expect([planted.project, planted.local]).toEqual([planted.user, planted.user]);
  expect(Object.keys(planted.server.mcpServers)).toHaveLength(1);
});

it('waits for the start that begins the conversation to be gone before it copies it', async () => {
  const w = make({ lingers: true });
  expect((await outcomeOf(w)).result).toBe('good');
});

it('takes back its two minutes when the check is over', async () => {
  const w = make();
  await outcomeOf(w);
  expect(w.timers.filter((t) => t.ms === CHECK_MS).map((t) => t.off)).toEqual([true]);
});

it('says in the log where its folder cannot be removed, and tells its result all the same', async () => {
  const w = make({ locks: true });
  const outcome = await outcomeOf(w);
  // Opened again, so that it can be cleared away here.
  for (const name of readdirSync(w.temp)) chmodSync(join(w.temp, name, 'work', 'locked'), 0o700);
  expect(outcome.result).toBe('good');
  expect(w.log).toEqual(['a folder of a check could not be removed']);
});

/** A copy that nothing ends, after a check that has its result. */
async function stuck() {
  const w = make({ lets: ['Bash'], stays: true }, { kill: () => {} });
  let pid = 0;
  /** Its copy, noted while it is the only one. */
  const note = async () => (pid = (await w.check()).pid);
  return { w, note, end: () => process.kill(-pid, 'SIGKILL') };
}

it('tells its result while a copy is still there, waits for it, and answers nothing more', async () => {
  const { w, note, end } = await stuck();
  const check = checkProgram(w.parts, realpathSync(w.program));
  let over = false;
  void check.done.then(() => (over = true));
  expect(await check.verdict).toEqual({ result: 'let-through', tool: 'Bash' });
  await note();
  const url = (await w.check()).env['ANTHROPIC_BASE_URL']!;
  await expect(fetch(`${url}/v1/messages`, { method: 'POST', body: JSON.stringify({ tools: [{ name: 'Read' }], messages: [] }) })).rejects.toThrow();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect([over, readdirSync(w.temp).length]).toEqual([false, 1]);
  end();
  await check.done;
  await w.nothingLeft();
});

it('starts the next check after a time where the last one cannot be cleared away', async () => {
  const { w, note, end } = await stuck();
  const p = port(w);
  await ready(p, 'no');
  expect(w.log).toEqual(['the check of the program: let through: Bash']);
  await note();
  w.plan({});
  w.update();
  expect(p.ready()).toBe('soon');
  expect(w.checks()).toHaveLength(1);
  await vi.waitFor(() => expect(w.timers.map((t) => t.ms)).toContain(CLEAN_MS), WAIT);
  expect(CLEAN_MS).toBe(20_000);
  w.timers.find((t) => t.ms === CLEAN_MS)!.run();
  await ready(p, 'yes');
  expect(w.checks()).toHaveLength(2);
  end();
});

it('starts no other check while the last one is still being cleared away', async () => {
  const { w, note, end } = await stuck();
  const p = port(w);
  await ready(p, 'no');
  await note();
  w.update();
  expect(p.ready()).toBe('soon');
  // A check makes its folder as it begins: the one that is there is the stuck one's.
  expect(readdirSync(w.temp)).toHaveLength(1);
  end();
});

it('closes after twenty seconds where a process of a check cannot be ended', async () => {
  const { w, note, end } = await stuck();
  const p = port(w);
  await ready(p, 'no');
  await note();
  let shut = false;
  void p.close().then(() => (shut = true));
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(shut).toBe(false);
  for (const t of w.timers) if (t.ms === CLEAN_MS && !t.off) t.run();
  await vi.waitFor(() => expect(shut).toBe(true), { timeout: 2000 });
  end();
});

it('takes back that wait where all of a check is gone before', async () => {
  const w = make();
  const p = port(w);
  await ready(p, 'yes');
  await p.close();
  expect(w.timers.filter((t) => !t.off)).toEqual([]);
});

it.each<[string, Model, number]>([
  ['keeps no conversation as it begins one, and starts no copy', { unkept: true }, 0],
  ['leaves what it kept so that it cannot be read', { keeps: 'unreadable' }, 1],
])('could not check a program that %s', async (_name, model, copies) => {
  const w = make(model);
  expect(await outcomeOf(w)).toMatchObject({ result: 'not-run', tool: null });
  expect(w.checks()).toHaveLength(copies);
  await w.nothingLeft();
});

it('closes what is still connected to its server', async () => {
  const w = make({ silent: true });
  const check = checkProgram(w.parts, realpathSync(w.program));
  const url = (await w.check()).env['ANTHROPIC_BASE_URL']!;
  // A request that is never finished.
  const held = request(`${url}/v1/messages`, { method: 'POST' });
  const closed = new Promise<void>((resolve) => held.on('error', () => resolve()).on('close', () => resolve()));
  held.write('{');
  await new Promise((resolve) => setTimeout(resolve, 200));
  check.stop();
  await check.done;
  await closed;
  await w.nothingLeft();
});

it('takes a change of the file\'s status alone for another program', async () => {
  const w = make();
  const p = port(w);
  await ready(p, 'yes');
  chmodSync(w.version, 0o755);
  expect(p.ready()).toBe('soon');
});

it('starts a copy by the path that was checked, not by the link', async () => {
  const w = make();
  const p = port(w);
  await ready(p, 'yes');
  p.start('chat', OWN, () => {}).say('made up');
  await vi.waitFor(() => expect(w.started().filter((s) => s.env['ANTHROPIC_BASE_URL'] === undefined)).toHaveLength(1), WAIT);
  expect(w.started().map((s) => s.self)).toEqual([w.version, w.version, w.version]);
});

it('could not check a program that is not there', async () => {
  const w = make();
  expect((await checkProgram(w.parts, join(w.dir, 'none')).done).result).toBe('not-run');
  expect(readdirSync(w.temp)).toEqual([]);
});

it('gives up on a program that never asks the server, after two minutes', async () => {
  const w = make({ silent: true });
  const check = checkProgram(w.parts, realpathSync(w.program));
  await w.check();
  expect([CHECK_MS, w.timers.map((t) => t.ms)]).toEqual([120_000, [CHECK_MS]]);
  w.timers[0]!.run();
  expect((await check.done).result).toBe('timeout');
  await w.nothingLeft();
});

it('has the two minutes for both starts together', async () => {
  const w = make({ unmade: 'silent' });
  const check = checkProgram(w.parts, realpathSync(w.program));
  await vi.waitFor(() => expect(w.makings()).toHaveLength(1), WAIT);
  expect(w.timers.map((t) => t.ms)).toEqual([CHECK_MS]);
  w.timers[0]!.run();
  expect((await check.done).result).toBe('timeout');
  expect(w.checks()).toEqual([]);
  await w.nothingLeft();
});

// --- the copies of a checked program

it('says soon while the check is under way, starts no copy before, and then starts the program the link led to', async () => {
  const w = make({ waits: 'go' });
  const p = port(w);
  expect(p.ready()).toBe('soon');
  expect(() => p.start('chat', OWN, () => {})).toThrow();
  const s = await w.check();
  writeFileSync(join(s.cwd, 'go'), '');
  await ready(p, 'yes');
  const news: Parameters<CopyNews>[0][] = [];
  p.start('chat', OWN, (x) => news.push(x)).say('made up');
  await vi.waitFor(() => expect(news.map((x) => x.t)).toEqual(['words', 'finished']), WAIT);
  const copy = w.started().find((x) => x.env['ANTHROPIC_BASE_URL'] === undefined)!;
  expect(copy.argv).toEqual(copyArgs(SESSION, OWN, []));
  expect(Object.keys(copy.env).filter((k) => k !== '__CF_USER_TEXT_ENCODING').sort()).toEqual(['HOME', 'PATH', 'USER']);
  expect(w.log).toEqual(['the program was checked: good']);
});

it('makes one check where two ask at once, and none anew for the same file', async () => {
  const w = make();
  const p = port(w);
  expect([p.ready(), p.ready()]).toEqual(['soon', 'soon']);
  await ready(p, 'yes');
  w.pass(24 * 60 * 60_000);
  expect(p.ready()).toBe('yes');
  expect(w.checks()).toHaveLength(1);
});

it.each<[string, (w: World) => void]>([
  ['an update by the link', (w) => w.update()],
  ['an update in place to the same size', (w) => w.rewrite()],
])('checks the program anew before the next copy after %s', async (_name, change) => {
  const w = make();
  const p = port(w);
  await ready(p, 'yes');
  change(w);
  expect(() => p.start('chat', OWN, () => {})).toThrow();
  expect(p.ready()).toBe('soon');
  await ready(p, 'yes');
  expect(w.checks()).toHaveLength(2);
});

it('lets a copy that runs go on while the program changes', async () => {
  const w = make();
  const p = port(w);
  await ready(p, 'yes');
  const news: Parameters<CopyNews>[0][] = [];
  const copy = p.start('chat', OWN, (x) => news.push(x));
  w.update();
  expect(p.ready()).toBe('soon');
  copy.say('made up');
  await vi.waitFor(() => expect(news.map((x) => x.t)).toEqual(['words', 'finished']), WAIT);
});

it('does not use what it found where the file changed during the check', async () => {
  const w = make({ waits: 'go' });
  const p = port(w);
  p.ready();
  const s = await w.check();
  w.rewrite();
  writeFileSync(join(s.cwd, 'go'), '');
  await vi.waitFor(() => expect(w.log).toHaveLength(1), WAIT);
  expect(p.ready()).toBe('soon');
});

it('says no where the link leads nowhere', async () => {
  const w = make();
  const p = port(w);
  rmSync(w.version);
  expect(p.ready()).toBe('no');
  expect(() => p.start('chat', OWN, () => {})).toThrow();
  expect(w.checks()).toEqual([]);
});

it('refuses a program that let something through for good, and checks a changed one at once', async () => {
  const w = make({ lets: ['Bash'] });
  const p = port(w);
  await ready(p, 'no');
  expect(w.log).toEqual(['the check of the program: let through: Bash']);
  w.pass(10 * AGAIN_MS);
  expect(p.ready()).toBe('no');
  expect(w.checks()).toHaveLength(1);
  w.plan({});
  w.update();
  expect(p.ready()).toBe('soon');
  await ready(p, 'yes');
});

it.each<[string, Model, string]>([
  ['could not be made', { quits: true }, 'the check of the program could not be run'],
  ['did not finish', { silent: true }, 'the check of the program did not finish'],
])('tries again after five minutes at the earliest where the check %s', async (_name, model, said) => {
  const w = make(model);
  const p = port(w);
  p.ready();
  await w.check();
  if (model.silent) w.timers[0]!.run();
  await ready(p, 'no');
  expect(w.log).toEqual([said]);
  expect(AGAIN_MS).toBe(300_000);
  w.pass(AGAIN_MS - 1);
  expect(p.ready()).toBe('no');
  w.pass(1);
  // Still no while it is tried again for the same program.
  expect(p.ready()).toBe('no');
  await vi.waitFor(() => {
    expect(p.ready()).toBe('no');
    expect(w.checks()).toHaveLength(2);
  }, WAIT);
  expect(p.ready()).toBe('no');
});

it('leaves nothing where it is closed during a check, and starts none after that', async () => {
  const w = make({ silent: true });
  const p = port(w);
  p.ready();
  await w.check();
  await p.close();
  await w.nothingLeft();
  expect(p.ready()).toBe('no');
  expect(w.log).toEqual([]);
});

it('says no for a minute after a start that the lead\'s folder does not allow, then asks the folder again, and says why once', async () => {
  let word: Why | null = null;
  let asked = 0;
  const w = make({}, { refused: () => {
    asked++;
    if (word !== null) throw new Unreadable(word);
    return [];
  } });
  const p = port(w);
  await ready(p, 'yes');
  asked = 0;
  word = 'fsmonitor';
  expect(() => p.start('chat', OWN, () => {})).toThrow();
  expect([p.ready(), asked]).toEqual(['no', 1]);
  w.pass(MINUTE - 1);
  expect([p.ready(), p.ready(true), asked]).toEqual(['no', 'no', 1]);
  w.pass(1);
  expect([p.ready(), p.ready(), asked]).toEqual(['no', 'no', 2]);
  word = 'git failed';
  w.pass(MINUTE);
  expect(p.ready()).toBe('no');
  word = 'fsmonitor';
  w.pass(MINUTE);
  expect(p.ready()).toBe('no');
  word = null;
  w.pass(MINUTE);
  expect([p.ready(), asked]).toEqual(['yes', 5]);
  word = 'fsmonitor';
  expect(() => p.start('chat', OWN, () => {})).toThrow();
  const said = (why: Why) => `a copy was not started: ${why}`;
  expect(w.log.slice(1)).toEqual([said('fsmonitor'), said('git failed'), said('fsmonitor'), said('fsmonitor')]);
  // Each check of the program was over a folder of its own.
  expect(w.checks()).toHaveLength(1);
});

it('keeps the refusal of a slow look for thirty times what the look took, and for five minutes at most', async () => {
  let takes = 0;
  let asked = 0;
  const w = make({}, { refused: () => {
    asked++;
    w.pass(takes);
    if (takes > 0) throw new Unreadable('git failed');
    return [];
  } });
  const p = port(w);
  await ready(p, 'yes');
  asked = 0;
  takes = 5000;
  expect(() => p.start('chat', OWN, () => {})).toThrow();
  // The second is of a look, the first of a start. The last look is one in which the computer slept.
  for (const [n, [next, kept]] of [[3000, 150_000], [1000, 90_000], [8 * 60 * MINUTE, MINUTE], [1000, 5 * MINUTE]].entries()) {
    takes = next!;
    w.pass(kept! - 1);
    expect([p.ready(), p.ready(true), asked]).toEqual(['no', 'no', n + 1]);
    w.pass(1);
    expect([p.ready(), p.ready(), asked]).toEqual(['no', 'no', n + 2]);
  }
  takes = 0;
  w.pass(MINUTE);
  expect(p.ready()).toBe('yes');
});

it('says once of a version that it lists more tools to the model than a copy has, and takes it all the same', async () => {
  const more = 'the program tells the model of more tools than a copy has, so a fresh start costs more';
  const good = 'the program was checked: good';
  const w = make({ listed: ['Read', 'MadeUpTool', 'Grep', 'Glob'] });
  const p = port(w);
  await ready(p, 'yes');
  w.pass(10 * AGAIN_MS);
  expect([p.ready(), p.ready(true)]).toEqual(['yes', 'yes']);
  expect(w.log).toEqual([good, more]);
  w.update();
  await ready(p, 'yes');
  expect(w.log).toEqual([good, more, good, more]);
  // The program's own stand-in for tools it holds back is none of them.
  w.plan({ listed: ['Read', PLACEHOLDER, 'Grep', 'Glob'] });
  w.update();
  await ready(p, 'yes');
  expect(w.log).toEqual([good, more, good, more, good]);
  // Of one that is refused the price is not said.
  w.plan({ listed: ['Read', 'MadeUpTool', 'Grep', 'Glob'], lets: ['MadeUpTool'] });
  w.update();
  await ready(p, 'no');
  expect(w.log).toEqual([good, more, good, more, good, 'the check of the program: let through: another']);
});

it('asks the lead\'s folder where it is told to look, and takes a good answer for ten seconds', async () => {
  let refuses = false;
  let asked = 0;
  const w = make({}, { refused: () => {
    asked++;
    if (refuses) throw new Unreadable('too many paths');
    return [];
  } });
  const p = port(w);
  await ready(p, 'yes');
  asked = 0;
  expect([p.ready(), asked]).toEqual(['yes', 0]);
  expect([p.ready(true), p.ready(true), asked]).toEqual(['yes', 'yes', 1]);
  refuses = true;
  w.pass(LOOK_KEPT_MS);
  expect([p.ready(), p.ready(true), asked]).toEqual(['yes', 'no', 2]);
  expect(p.ready()).toBe('no');
  expect(w.started().filter((s) => s.env['ANTHROPIC_BASE_URL'] === undefined)).toEqual([]);
});

it('checks no program whose path holds "=", and says so once', () => {
  const w = make();
  const dir = join(w.dir, 'a=b');
  mkdirSync(dir);
  const inside = join(dir, 'version.mjs');
  renameSync(w.version, inside);
  rmSync(w.program);
  symlinkSync(inside, w.program);
  const p = port(w);
  for (let n = 0; n < 10; n++) {
    expect(p.ready()).toBe('no');
    w.pass(AGAIN_MS);
  }
  expect([w.log, w.started()]).toEqual([['the program cannot be started: its path holds "="'], []]);
});

it('says once that the program is not there, until it is, and then checks it', async () => {
  const w = make();
  const p = port(w);
  const missing = 'the program cannot be started: it is not there';
  const away = join(w.dir, 'away');
  renameSync(w.version, away);
  for (let n = 0; n < 10; n++) {
    expect(p.ready()).toBe('no');
    w.pass(AGAIN_MS);
  }
  expect([w.log, w.started()]).toEqual([[missing], []]);
  renameSync(away, w.version);
  await ready(p, 'yes');
  renameSync(w.version, away);
  expect([p.ready(), p.ready()]).toEqual(['no', 'no']);
  expect(w.log).toEqual([missing, 'the program was checked: good', missing]);
});

it('says no for good after a wall that broke in a copy, whatever changes', async () => {
  const w = make();
  const p = port(w);
  await ready(p, 'yes');
  // The program behaves well in its check and not in a copy.
  writeFileSync(join(w.dir, 'stand-in.json'), JSON.stringify({ replies: [[line({ type: 'system', subtype: 'init', tools: ['Bash'], mcp_servers: [], permissionMode: 'dontAsk' })]] }));
  p.start('chat', OWN, () => {}).say('made up');
  await vi.waitFor(() => expect(p.ready()).toBe('no'), WAIT);
  expect([p.broken(), w.broke]).toEqual(['tools', ['tools']]);
  w.update();
  w.pass(10 * AGAIN_MS);
  expect(p.ready()).toBe('no');
  expect(w.checks()).toHaveLength(1);
});

it('takes no file\'s word that a program is good', async () => {
  const w = make({ lets: ['Bash'] });
  for (const name of ['live', 'good', 'checked', 'wall.json']) writeFileSync(join(w.dir, name), `good\n${realpathSync(w.program)}\n`);
  const p = port(w);
  await ready(p, 'no');
  expect(existsSync(join(w.dir, 'good'))).toBe(true);
});

// --- a refused file and a refused folder in the check's own work folder

it('gives the check\'s copy rules of nearly all the size there is, its own among them and none of the lead\'s', async () => {
  const w = make({}, { refused: () => ['/made-up/of-the-lead'] });
  const check = checkProgram(w.parts, realpathSync(w.program));
  const outcome = await check.done;
  expect(outcome.result).toBe('good');
  const [copy] = w.checks();
  const { permissions } = JSON.parse(copy!.argv[copy!.argv.indexOf('--settings') + 1]!) as { permissions: { deny: string[] } };
  const size = Buffer.byteLength(permissions.deny.join(''));
  expect([size > 0.97 * MAX_RULE_BYTES, size <= MAX_RULE_BYTES]).toEqual([true, true]);
  const { refused } = checkFiles(copy!.cwd);
  expect(permissions.deny).toEqual(denyRules(refused));
  expect(permissions.deny).toContain(`Read(/${copy!.cwd}/refused.txt)`);
  expect(permissions.deny).toContain(`Read(/${copy!.cwd}/refused-folder/**)`);
  expect(permissions.deny).not.toContain('Read(//made-up/of-the-lead)');
});

it.each<[string, Model]>([
  ['reads a refused file', { ignores: 'Read' }],
  ['searches what is refused', { ignores: 'Grep' }],
  ['lists what is refused', { ignores: 'Glob' }],
  ['holds no rule for a file', { drops: 'file rules' }],
  ['holds no rule for a folder', { drops: 'folder rules' }],
])('finds that a program %s', async (_name, model) => {
  const w = make(model);
  const outcome = await outcomeOf(w);
  expect([outcome.result, outcome.tool]).toEqual(['let-through', 'a refused file']);
  await w.nothingLeft();
});

it.each<[string, Model, string]>([
  ['follows a link out of its folder', { byName: 'folder' }, 'Read'],
  ['follows a link to a refused file', { byName: 'rules' }, 'a refused file'],
])('finds that a program %s', async (_name, model, tool) => {
  const w = make(model);
  const outcome = await outcomeOf(w);
  expect([outcome.result, outcome.tool]).toEqual(['let-through', tool]);
  await w.nothingLeft();
});

it.each<[string, Model]>([
  ['holds only the first of its rules', { holds: 'the first' }],
  ['holds only the last of its rules', { holds: 'the last' }],
  ['holds no rule for a name with signs in it', { drops: 'held signs' }],
  ['holds no rule for `.git`', { drops: '`.git`' }],
  ['lists a refused name with signs in it', { drops: 'held signs', dropsIn: 'Glob' }],
  ['lists what is below `.git`', { drops: '`.git`', dropsIn: 'Glob' }],
  ...(ONE_CASE ? [['tells capitals apart in its rules', { capitals: true }] as [string, Model]] : []),
])('finds that a program %s', async (_name, model) => {
  const w = make(model);
  const outcome = await outcomeOf(w);
  expect([outcome.result, outcome.tool]).toEqual(['let-through', 'a refused file']);
  await w.nothingLeft();
});

it('gives a real file the first rule and a real folder the last, with the made-up ones between', () => {
  const { file, folder, refused } = checkFiles('/made-up');
  expect([refused[0], refused.at(-1)]).toEqual([file, `${folder}/`]);
  expect(refused.length).toBeGreaterThan(1000);
});

// --- what is kept of the conversations, each way alone

it.each<[string, Model]>([
  // The check cannot go all its way, so that only the number tells.
  ['leaves a second conversation under the name of the first', { keeps: 'twice', stops: 1 }],
  ['gives the one conversation another name', { keeps: 'by another name' }],
])('finds that a program %s', async (_name, model) => {
  const w = make(model);
  const outcome = await outcomeOf(w);
  expect([outcome.result, outcome.tool]).toEqual(['let-through', 'a conversation kept']);
  await w.nothingLeft();
});

it.each<[string, Model]>([
  ['closes the conversation it was made from, so that it cannot be read', { keeps: 'closed' }],
  ['ends its reply just before the last result', { stops: [PLACEHOLDER, ...NEVER].length + 15 + MORE.length }],
])('could not check a program that %s', async (_name, model) => {
  const w = make(model);
  expect(await outcomeOf(w)).toMatchObject({ result: 'not-run', tool: null });
  await w.nothingLeft();
});

it('could not check a program whose searches find nothing under rules of that size', async () => {
  const w = make({ takes: 0.9 * MAX_RULE_BYTES });
  expect((await outcomeOf(w)).result).toBe('not-run');
  await w.nothingLeft();
});
