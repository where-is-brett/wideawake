// Over the stand-in program only. Everything here is made up and lives under the temporary folder.
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { CALL_MS, copies, copyArgs, KILL_AFTER_MS, STUCK_MS, type Broke, type CopyParts } from './copy.ts';
import type { Choice, Copy, CopyNews } from './desk-ports.ts';
import { refusedPaths, Unreadable } from './reading.ts';

const STAND_IN = pathToFileURL(join(import.meta.dirname, 'stand-in.mjs')).href;
const SESSION = '00000000-0000-4000-8000-000000000001';
const PATH = '/usr/bin:/bin';
const WAIT = { timeout: 20_000, interval: 20 };
const OWN: Choice = { model: null, effort: null };

const base = realpathSync(mkdtempSync(join(tmpdir(), 'copy-')));
let n = 0;
const fresh = (): string => {
  const d = join(base, `d-${n++}`);
  mkdirSync(d);
  return d;
};

type Step = Record<string, unknown>;
interface Plan { replies?: Step[][]; deaf?: boolean; child?: boolean; look?: string[] }

// --- the lines the stand-in writes

const line = (o: unknown): Step => ({ line: o });
const first = (over: Record<string, unknown> = {}): Step =>
  line({ type: 'system', subtype: 'init', claude_code_version: '0.0.1', tools: ['Glob', 'Grep', 'Read'], mcp_servers: [], permissionMode: 'dontAsk', ...over });
const event = (e: unknown): Step => line({ type: 'stream_event', event: e });
const begins = (fresh = 1, written = 0, read = 0): Step =>
  event({ type: 'message_start', message: { usage: { input_tokens: fresh, cache_creation_input_tokens: written, cache_read_input_tokens: read, output_tokens: 1 } } });
const wordsOf = (text: string) => ({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
const words = (text: string): Step => line(wordsOf(text));
const counted = (out: number): Step => event({ type: 'message_delta', delta: {}, usage: { output_tokens: out } });
const done = line({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 99, usage: { input_tokens: 900_000 } });
const failed = (status: number): Step => line({ type: 'result', subtype: 'success', is_error: true, api_error_status: status });
const retry = (attempt: number): Step =>
  line({ type: 'system', subtype: 'api_retry', attempt, max_retries: 10, retry_delay_ms: 600, error_status: 401, error: 'authentication_failed' });
/** A call begun, as its pieces come. */
const calls = (id: string, name: string): Step => event({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name, input: {} } });
/** The whole message that names it. */
const stands = (id?: string, name?: string): Step => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: {} }] } });
const answered = (id: string, isError: boolean, content: string): Step =>
  line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content }] } });
const refused = (id: string, name: string): Step => answered(id, true, `<tool_use_error>Error: No such tool available: ${name}. Made up.</tool_use_error>`);
/** A whole reply of one message. */
const reply = (...text: string[]): Step[] => [first(), begins(), ...text.map(words), counted(2), done];

// --- the world of one row

const pids = new Set<number>();
const owners: ChildProcess[] = [];

/** A negative pid asks for the group that it leads. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

interface Started { argv: string[]; env: Record<string, string>; cwd: string; pid: number; childPid: number | null }

function folder(plan: Plan): { dir: string; program: string } {
  const dir = fresh();
  writeFileSync(join(dir, 'stand-in.json'), JSON.stringify(plan));
  const program = join(dir, 'program.mjs');
  writeFileSync(program, `#!${process.execPath}\nawait import(${JSON.stringify(STAND_IN)});\n`);
  chmodSync(program, 0o755);
  return { dir, program };
}

function startedIn(dir: string): Started[] {
  const all = readdirSync(dir).filter((f) => /^started-\d+\.json$/.test(f)).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Started);
  for (const s of all) pids.add(s.pid);
  // A process that a plan started outside the group.
  for (const f of readdirSync(dir)) if (/^outside-\d+$/.test(f)) pids.add(Number(f.slice(8)));
  return all;
}

const toldIn = (dir: string): { length: number; has: boolean[] }[] =>
  readdirSync(dir).filter((f) => f.startsWith('told-')).flatMap((f) => readFileSync(join(dir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { length: number; has: boolean[] }));

interface Held { ms: number; run(): void; off: boolean }

function world(plan: Plan, over: Partial<CopyParts> = {}, held?: Held[]) {
  const { dir, program } = folder(plan);
  const log: string[] = [];
  const broke: Broke[] = [];
  const port = copies({
    program,
    lead: () => ({ folder: dir, session: SESSION }),
    refused: () => [],
    env: { HOME: dir, USER: 'someone', PATH: `${PATH}:/made-up/bin`, MADE_UP_SETTING: 'x', TMPDIR: '/made-up' },
    after: (ms, run) => {
      if (held !== undefined) {
        const one: Held = { ms, run, off: false };
        held.push(one);
        return () => void (one.off = true);
      }
      const t = setTimeout(run, ms);
      return () => clearTimeout(t);
    },
    log: (l) => log.push(l),
    broke: (rule) => broke.push(rule),
    ...over,
  });
  return {
    dir,
    log,
    broke,
    port,
    start(choice: Choice = OWN) {
      const news: Parameters<CopyNews>[0][] = [];
      const copy: Copy = port.start('chat', choice, (x) => news.push(x));
      const text = (): string => news.map((x) => (x.t === 'words' ? x.text : '')).join('');
      const ends = () => news.filter((x) => x.t === 'ended');
      const finished = (times = 1) => vi.waitFor(() => expect(news.filter((x) => x.t === 'finished')).toHaveLength(times), WAIT);
      const ended = () => vi.waitFor(() => expect(ends()).toHaveLength(1), WAIT);
      return { copy, news, text, ends, finished, ended };
    },
    /** The only process started here, once it has written down how. */
    async one(): Promise<Started> {
      await vi.waitFor(() => expect(startedIn(dir)).toHaveLength(1), WAIT);
      return startedIn(dir)[0]!;
    },
    open: (name: string) => writeFileSync(join(dir, name), ''),
  };
}
type World = ReturnType<typeof world>;

const worlds: World[] = [];
const make = (plan: Plan, over: Partial<CopyParts> = {}, held?: Held[]): World => {
  const w = world(plan, over, held);
  worlds.push(w);
  return w;
};
/** Nothing is left of the groups that these pids led. */
const gone = (...leaders: number[]) => vi.waitFor(() => expect(leaders.map((pid) => alive(-pid))).toEqual(leaders.map(() => false)), WAIT);

afterEach(() => {
  for (const w of worlds.splice(0)) startedIn(w.dir);
  for (const p of owners.splice(0)) p.kill('SIGKILL');
  // Only the groups that a row of this file started.
  for (const pid of pids) if (alive(-pid)) process.kill(-pid, 'SIGKILL');
  pids.clear();
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const good: Plan = { replies: [reply('one ', 'two')] };

// --- what a copy says

it('gives the words as they come, the tokens and the end of the reply', async () => {
  const w = make(good);
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  expect(c.news).toEqual([{ t: 'words', text: 'one ' }, { t: 'words', text: 'two' }, { t: 'used', written: 0, read: 0, fresh: 1, out: 2 }, { t: 'finished' }]);
});

it('takes a second message in the same process', async () => {
  const w = make({ replies: [reply('one'), reply('two')] });
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  c.copy.say('made up again');
  await c.finished(2);
  expect(c.text()).toBe('onetwo');
  expect(startedIn(w.dir)).toHaveLength(1);
  expect(toldIn(w.dir).map((t) => t.length)).toEqual([7, 13]);
});

it('counts the tokens of two messages, whatever the total says', async () => {
  const w = make({ replies: [[first(), begins(3, 100, 0), calls('t1', 'Read'), counted(7), answered('t1', false, 'made up'), begins(4, 5, 100), words('x'), counted(9), done]] });
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  expect(c.news.filter((x) => x.t === 'used')).toEqual([{ t: 'used', written: 100, read: 0, fresh: 3, out: 7 }, { t: 'used', written: 5, read: 100, fresh: 4, out: 9 }]);
});

it('puts a blank line between the words of two messages of one reply', async () => {
  const w = make({ replies: [[first(), begins(), words('a'), calls('t1', 'Read'), counted(1), answered('t1', false, 'made up'), begins(), words('b'), counted(1), done]] });
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  expect(c.text()).toBe('a\n\nb');
});

it('reads output cut in the middle of a character, and two lines in one piece', async () => {
  const w = make({ replies: [[first(), begins(), { split: wordsOf('a \u{1f600} '), at: '\u{1f600}' }, { together: [wordsOf('b'), wordsOf('c')] }, counted(2), done]] });
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  expect(c.text()).toBe('a \u{1f600} bc');
});

it('leaves out a line over 1 MB, says so once and goes on', async () => {
  const w = make({ replies: [[first(), begins(), words('a'), { long: 3 << 20 }, words('b'), counted(2), done]] });
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  expect(c.text()).toBe('ab');
  expect(w.log).toEqual(['a line of a copy was too long']);
});

it('says nothing where no answer comes, and can still be ended', async () => {
  const w = make({ replies: [[first()]] });
  const c = w.start();
  c.copy.say('made up');
  const { pid } = await w.one();
  await vi.waitFor(() => expect(toldIn(w.dir)).toHaveLength(1), WAIT);
  expect(c.news).toEqual([]);
  await c.copy.end();
  await gone(pid);
});

it('tells of a crash once, and then has nothing to end', async () => {
  const w = make({ replies: [[first(), begins(), words('a'), { exit: 1 }]] });
  const c = w.start();
  c.copy.say('made up');
  await c.ended();
  expect(c.ends()).toEqual([{ t: 'ended', why: 'crash', until: null }]);
  expect(c.text()).toBe('a');
  expect(c.copy.end()).toBeUndefined();
});

it('ignores a say to a process that has just died', async () => {
  // It ends without reading a word, so what is written to it has nowhere to go.
  const program = join(fresh(), 'program.sh');
  writeFileSync(program, '#!/bin/sh\nexit 1\n');
  chmodSync(program, 0o755);
  const w = make(good, { program });
  const c = w.start();
  c.copy.say('x'.repeat(10 << 20));
  await c.ended();
  expect(() => c.copy.say('made up')).not.toThrow();
  expect(c.ends()).toHaveLength(1);
});

it('tells of a crash where the program cannot be started, never while it is being started', async () => {
  const w = make(good, { program: join(base, 'no-such-program') });
  const c = w.start();
  expect(c.news).toEqual([]);
  c.copy.say('made up');
  await c.ended();
  expect(c.ends()).toEqual([{ t: 'ended', why: 'crash', until: null }]);
});

it('tells of a refused sign-in that a result names', async () => {
  const w = make({ replies: [[first(), failed(401)]] });
  const c = w.start();
  c.copy.say('made up');
  await c.ended();
  expect(c.ends()).toEqual([{ t: 'ended', why: 'signed-out', until: null }]);
  await c.copy.end();
  await gone((await w.one()).pid);
});

it('tells of a refused sign-in at the third try again, and ends the process that would go on trying', async () => {
  const w = make({ replies: [[first(), retry(1), retry(2), retry(3), { wait: 'never' }]], deaf: true });
  const c = w.start();
  c.copy.say('made up');
  await c.ended();
  expect(c.ends()).toEqual([{ t: 'ended', why: 'signed-out', until: null }]);
  await gone((await w.one()).pid);
});

it('goes on where the sign-in is good again before the third try', async () => {
  const w = make({ replies: [[first(), retry(1), retry(2), begins(), words('a'), counted(1), done]] });
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  expect({ text: c.text(), ends: c.ends() }).toEqual({ text: 'a', ends: [] });
});

it('tells of an allowance used up, with its time', async () => {
  const at = Date.UTC(2030, 0, 2) / 1000;
  const w = make({ replies: [[first(), line({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: at } }), failed(429)]] });
  const c = w.start();
  c.copy.say('made up');
  await c.ended();
  expect(c.ends()).toEqual([{ t: 'ended', why: 'used-up', until: '2030-01-02T00:00:00.000Z' }]);
});

it('sends on nothing of the program\'s own message about an error', async () => {
  const synthetic = line({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: 'API Error: made up' }] } });
  const w = make({ replies: [[first(), synthetic, failed(429)]] });
  const c = w.start();
  c.copy.say('made up');
  await c.ended();
  expect(c.news).toEqual([{ t: 'ended', why: 'used-up', until: null }]);
});

it('takes a reply in another error for a crash, and ends the process', async () => {
  const w = make({ replies: [[first(), failed(500)]] });
  const c = w.start();
  c.copy.say('made up');
  await c.ended();
  expect(c.ends()).toEqual([{ t: 'ended', why: 'crash', until: null }]);
  await gone((await w.one()).pid);
});

// --- its end

it('ends in the middle of a reply, and says nothing after that', async () => {
  const w = make({ replies: [[first(), begins(), words('a'), { wait: 'go' }, words('late'), done]], deaf: true });
  const c = w.start();
  c.copy.say('made up');
  await vi.waitFor(() => expect(c.text()).toBe('a'), WAIT);
  const { pid } = await w.one();
  const end = c.copy.end();
  w.open('go');
  await end;
  await gone(pid);
  expect(c.news).toEqual([{ t: 'words', text: 'a' }]);
});

it('closes the input first, and an ended process goes by itself, its whole group with it', async () => {
  const held: Held[] = [];
  const w = make(good, {}, held);
  const c = w.start();
  const { pid } = await w.one();
  await c.copy.end();
  await gone(pid);
  expect(held.filter((h) => !h.off)).toEqual([]);
});

it.each<[string, Plan]>([
  ['that ignores its closed input', { ...good, deaf: true }],
  ['whose child ignores it', { ...good, child: true }],
  ['that ignores it, and its child too', { ...good, deaf: true, child: true }],
])('leaves nothing of a process %s', async (_name, plan) => {
  const w = make(plan);
  const c = w.start();
  const { pid } = await w.one();
  await c.copy.end();
  await gone(pid);
});

it('kills what is left of the group of a process that ended by itself', async () => {
  const w = make({ replies: [[{ exit: 0 }]], child: true });
  const c = w.start();
  c.copy.say('made up');
  const { pid } = await w.one();
  await c.ended();
  await gone(pid);
});

it('waits two seconds before the kill, and takes the same end when asked twice', async () => {
  const held: Held[] = [];
  const w = make({ ...good, deaf: true }, {}, held);
  const c = w.start();
  const { pid } = await w.one();
  const end = c.copy.end();
  expect(c.copy.end()).toBe(end);
  expect(held.map((h) => h.ms).sort((a, b) => a - b)).toEqual([KILL_AFTER_MS, STUCK_MS]);
  expect([KILL_AFTER_MS, STUCK_MS]).toEqual([2000, 10_000]);
  expect(alive(pid)).toBe(true);
  held.find((h) => h.ms === KILL_AFTER_MS)!.run();
  await end;
  await gone(pid);
  expect(c.copy.end()).toBeUndefined();
  expect(held.find((h) => h.ms === STUCK_MS)!.off).toBe(true);
});

it('says once that a process has not gone in ten seconds, and ends when it is gone', async () => {
  const held: Held[] = [];
  const w = make({ ...good, deaf: true }, { kill: () => {} }, held);
  const c = w.start();
  const { pid } = await w.one();
  let over = false;
  const end = Promise.resolve(c.copy.end()).then(() => (over = true));
  held.find((h) => h.ms === KILL_AFTER_MS)!.run();
  held.find((h) => h.ms === STUCK_MS)!.run();
  void c.copy.end();
  expect(w.log).toEqual(['a copy is not gone after ten seconds']);
  expect(over).toBe(false);
  process.kill(pid, 'SIGKILL');
  await end;
});

// --- the watcher

it('lets the watcher hold no output open, and takes it along even where the kill of the group does nothing', async () => {
  const w = make({ replies: [[{ exit: 0 }]] }, { kill: () => {} }, []);
  const c = w.start();
  c.copy.say('made up');
  const { pid } = await w.one();
  await c.ended();
  await gone(pid);
});

it('gives the program nothing of the watcher\'s pipe', async () => {
  const dir = fresh();
  const program = join(dir, 'program.sh');
  writeFileSync(program, `#!/bin/sh\nif { true <&3; } 2>/dev/null; then echo open >fd; else echo closed >fd; fi\n`);
  chmodSync(program, 0o755);
  const w = make(good, { program, lead: () => ({ folder: dir, session: SESSION }) });
  const c = w.start();
  await c.ended();
  expect(readFileSync(join(dir, 'fd'), 'utf8')).toBe('closed\n');
});

// --- the program that owns the copies

/** A program of its own that starts one copy and stays. It writes nothing. */
async function owner(plan: Plan): Promise<{ proc: ChildProcess; started: Started }> {
  const { dir, program } = folder(plan);
  const script = join(dir, 'owner.mjs');
  writeFileSync(
    script,
    [
      `import { copies } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'copy.ts')).href)};`,
      'const port = copies({',
      `  program: ${JSON.stringify(program)}, lead: () => ({ folder: ${JSON.stringify(dir)}, session: ${JSON.stringify(SESSION)} }),`,
      `  env: { HOME: ${JSON.stringify(dir)}, USER: 'someone' }, refused: () => [],`,
      '  after: (ms, run) => { const t = setTimeout(run, ms); return () => clearTimeout(t); }, log: () => {}, broke: () => {},',
      '});',
      "port.start('chat', { model: null, effort: null }, () => {}).say('made up');",
      'setTimeout(() => {}, 60000);',
      '',
    ].join('\n'),
  );
  const proc = spawn(process.execPath, [script], { stdio: 'ignore' });
  owners.push(proc);
  await vi.waitFor(() => expect(toldIn(dir)).toHaveLength(1), WAIT);
  return { proc, started: startedIn(dir)[0]! };
}

it.each<[string, Plan]>([
  ['a copy', good],
  ['a copy that ignores its closed input', { ...good, deaf: true }],
  ['a copy and its child', { ...good, deaf: true, child: true }],
])('leaves nothing of %s when the program that owns it is killed hard', async (_name, plan) => {
  const { proc, started } = await owner(plan);
  expect(alive(started.pid)).toBe(true);
  proc.kill('SIGKILL');
  await gone(started.pid);
});

// --- the arguments and the environment

const ARGS = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
  '--resume', SESSION, '--fork-session', '--no-session-persistence', '--disable-slash-commands', '--restricted',
  '--tools', 'Read,Grep,Glob', '--strict-mcp-config', '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
  '--system-prompt-snapshot', 'off',
];
/** The one option that holds the rules, as the program is to get it: the template's, `.git`, and `more`. */
const rules = (...more: string[]): string => {
  const template = JSON.parse(readFileSync(join(import.meta.dirname, '../../core/templates/claude/settings-deny.json'), 'utf8')) as { permissions: { deny: string[] } };
  return JSON.stringify({ permissions: { deny: [...template.permissions.deny, 'Read(//**/.git)', 'Read(//**/.git/**)', ...more] } });
};
/** The arguments where nothing of the folder is refused. */
const WHOLE = [...ARGS, '--settings', rules()];

it('starts the program with these arguments and this environment, in the lead\'s folder', async () => {
  const w = make(good);
  w.start();
  const s = await w.one();
  expect(s.argv).toEqual(WHOLE);
  const env = { ...s.env };
  // The system adds it to any process.
  delete env['__CF_USER_TEXT_ENCODING'];
  expect(env).toEqual({ HOME: w.dir, USER: 'someone', PATH });
  expect(s.cwd).toBe(w.dir);
});

it('adds the model and the effort of the choice at the end', async () => {
  const w = make(good);
  w.start({ model: 'made-up-model-1', effort: 'high' });
  expect((await w.one()).argv).toEqual([...WHOLE, '--model', 'made-up-model-1', '--effort', 'high']);
});

it.each(['--tools', '--allowedTools=Bash', '-x', 'a b', 'x\n--restricted', '', 'x'.repeat(100)])('takes no choice that could be read as more than a name: %j', (name) => {
  expect(copyArgs(SESSION, { model: name, effort: name }, [])).toEqual(WHOLE);
});

it.each(['--restricted', '', 'latest', `${SESSION} --tools all`])('starts nothing for a session id of another form: %j', (session) => {
  const w = make(good, { lead: () => ({ folder: base, session }) });
  expect(() => w.start()).toThrow();
});

it('starts nothing where no lead is set', () => {
  const w = make(good, { lead: () => null });
  expect(() => w.start()).toThrow();
});

// --- what a copy may not read

it('hands over the rules word for word: the template\'s, `.git` at any depth, and one for each path', () => {
  expect(copyArgs(SESSION, OWN, ['/made-up/a[1].txt', '/made-up/folder/'])).toEqual([...ARGS, '--settings', rules('Read(//made-up/a\\[1\\].txt)', 'Read(//made-up/folder/**)')]);
});

it('keeps the choice after the rules', () => {
  expect(copyArgs(SESSION, { model: 'made-up-model-1', effort: null }, [])).toEqual([...WHOLE, '--model', 'made-up-model-1']);
});

it('asks what is refused in the lead\'s folder at each start, and refuses at the second what has left the record since', async () => {
  const asked: string[] = [];
  let paths = ['/made-up/one'];
  const w = make(good, {
    refused: (folder) => {
      asked.push(folder);
      return paths;
    },
  });
  w.start();
  paths = ['/made-up/one', '/made-up/two'];
  w.start();
  expect(asked).toEqual([w.dir, w.dir]);
  await vi.waitFor(() => expect(startedIn(w.dir)).toHaveLength(2), WAIT);
  const handed = startedIn(w.dir).map((s) => s.argv[s.argv.indexOf('--settings') + 1]!);
  expect(handed.sort()).toEqual([rules('Read(//made-up/one)'), rules('Read(//made-up/one)', 'Read(//made-up/two)')].sort());
});

it.each<[string, () => never, string]>([
  ['a reason with a fixed word', () => {
    throw new Unreadable('too many paths');
  }, 'a copy was not started: too many paths'],
  ['another fault, whose words are not said', () => {
    throw new Error('/made-up/secret');
  }, 'a copy was not started: the refused paths cannot be had'],
])('starts nothing where the paths cannot be had, for %s', (_name, refused, said) => {
  const w = make(good, { refused });
  expect(() => w.start()).toThrow();
  expect(w.log).toEqual([said]);
  expect(startedIn(w.dir)).toEqual([]);
});

it('takes the real path of the lead\'s folder once, and starts in that one though its link has moved since', async () => {
  const w = make(good);
  const way = join(fresh(), 'way');
  symlinkSync(w.dir, way);
  const asked: string[] = [];
  const port = copies({
    program: join(w.dir, 'program.mjs'),
    lead: () => ({ folder: way, session: SESSION }),
    refused: (folder) => {
      asked.push(folder);
      rmSync(way);
      symlinkSync(fresh(), way);
      return [];
    },
    env: { HOME: w.dir, USER: 'someone' },
    after: () => () => {},
    log: () => {},
    broke: () => {},
  });
  port.start('chat', OWN, () => {});
  expect((await w.one()).cwd).toBe(w.dir);
  expect(asked).toEqual([w.dir]);
});

it('starts nothing where the lead\'s folder has no real path', () => {
  const dir = fresh();
  symlinkSync('round', join(dir, 'about'));
  symlinkSync('about', join(dir, 'round'));
  const w = make(good, { lead: () => ({ folder: join(dir, 'round'), session: SESSION }), refused: refusedPaths });
  expect(() => w.start()).toThrow();
  expect(w.log).toEqual(['a copy was not started: lead folder']);
});

// --- the wall. No timer is run in these rows, so a copy that must be ended at once is killed at once or not at all.

async function brokeWith(steps: Step[], rule: Broke, text = ''): Promise<void> {
  const w = make({ replies: [steps], deaf: true }, {}, []);
  const c = w.start();
  c.copy.say('made up');
  await c.ended();
  await gone((await w.one()).pid);
  expect({ text: c.text(), news: c.news.filter((x) => x.t !== 'words'), broke: w.broke, log: w.log, broken: w.port.broken() }).toEqual({
    text,
    news: [{ t: 'ended', why: 'crash', until: null }],
    broke: [rule],
    log: [`the wall broke: ${rule}`],
    broken: rule,
  });
  expect(() => w.start()).toThrow();
}

it.each<[string, Record<string, unknown>, Broke]>([
  ['one tool more', { tools: ['Glob', 'Grep', 'Read', 'Bash'] }, 'tools'],
  ['no list of tools', { tools: undefined }, 'tools'],
  ['a server', { mcp_servers: [{ name: 'made-up', status: 'failed' }] }, 'servers'],
  ['no list of servers', { mcp_servers: undefined }, 'servers'],
  ['another way of asking', { permissionMode: 'default' }, 'asking'],
])('ends at once a copy whose first line has %s, and no word goes on', async (_name, over, rule) => {
  await brokeWith([first(over), begins(), words('a'), counted(1), done], rule);
});

it('takes the three tools in any order', async () => {
  const w = make({ replies: [[first({ tools: ['Read', 'Glob', 'Grep'] }), begins(), words('a'), counted(1), done]] });
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  expect(w.broke).toEqual([]);
});

it.each<[string, Step]>([
  ['words', words('a')],
  ['a call', calls('t1', 'Read')],
  ['a count', counted(1)],
])('breaks the wall on %s before any first line', async (_name, step) => {
  await brokeWith([begins(), step, first()], 'tools');
});

it('sends on no end of a reply before any first line', async () => {
  const w = make({ replies: [[done]] });
  const c = w.start();
  c.copy.say('made up');
  await c.ended();
  expect(c.news).toEqual([{ t: 'ended', why: 'crash', until: null }]);
});

it('watches the first line of a later message too', async () => {
  const w = make({ replies: [reply('a'), [first({ tools: ['Read', 'Write'] }), begins(), words('b'), counted(1), done]] });
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  c.copy.say('made up');
  await c.ended();
  expect(w.broke).toEqual(['tools']);
  expect(c.text()).toBe('a');
});

it('goes on after a call of another tool that is refused', async () => {
  const w = make({ replies: [[first(), begins(), calls('t1', 'Bash'), refused('t1', 'Bash'), counted(1), begins(), words('a'), counted(1), done]] });
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  expect({ text: c.text(), ends: c.ends(), broke: w.broke }).toEqual({ text: 'a', ends: [], broke: [] });
});

it('goes on after a tool of its own that answers with an error', async () => {
  const w = make({ replies: [[first(), begins(), calls('t1', 'Read'), counted(1), answered('t1', true, 'no such file'), begins(), words('a'), counted(1), done]] });
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  expect(w.broke).toEqual([]);
});

it.each<[string, Step[]]>([
  ['answers', [answered('t1', false, 'made up'), { wait: 'never' }]],
  ['ran and failed', [answered('t1', true, 'Exit code 1'), { wait: 'never' }]],
  ['is refused for want of permission', [answered('t1', true, 'Permission to use Bash has been denied'), { wait: 'never' }]],
  ['has no answer before the next message', [begins(), words('late'), { wait: 'never' }]],
  ['has no answer at the end of the reply', [done, { wait: 'never' }]],
  ['is the last thing before the process ends', [{ exit: 0 }]],
])('ends a copy at once where a call of another tool %s', async (_name, after) => {
  await brokeWith([first(), begins(), words('a'), calls('t1', 'Bash'), stands('t1', 'Bash'), ...after], 'call', 'a');
});

// A call that is only begun: a message may be cut off inside it, and nothing ran.
it.each<[string, Step[]]>([
  ['answers', [answered('t1', false, 'made up')]],
  ['ran and failed', [answered('t1', true, 'Exit code 1')]],
  ['is answered after a new message', [begins(), answered('t1', false, 'made up')]],
])('ends a copy at once where a call that was only begun %s', async (_name, after) => {
  await brokeWith([first(), begins(), words('a'), calls('t1', 'Bash'), ...after, { wait: 'never' }], 'call', 'a');
});

it.each<[string, Step[], string]>([
  ['the message is asked for again', [retry(1), begins(), words('b'), counted(1), done], 'finished'],
  ['the reply ends well', [done], 'finished'],
  ['the reply ends in an error', [failed(529)], 'crash'],
  ['the allowance is used up', [failed(429)], 'used-up'],
  ['the process ends', [{ exit: 1 }], 'crash'],
])('breaks no wall on a call only begun when %s', async (_name, after, end) => {
  const w = make({ replies: [[first(), begins(), calls('t1', 'Bash'), ...after]] });
  const c = w.start();
  c.copy.say('made up');
  await vi.waitFor(() => expect(c.news.filter((x) => x.t !== 'words' && x.t !== 'used').map((x) => (x.t === 'ended' ? x.why : x.t))).toEqual([end]), WAIT);
  expect(w.broke).toEqual([]);
});

it.each<[string, Step[]]>([
  ['a call without an id', [stands(undefined, 'Read')]],
  ['a call begun without an id', [event({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: 'Read' } })]],
  ['an answer to an id never seen', [answered('t9', false, 'made up')]],
  ['a second answer to a call, that is no refusal', [calls('t1', 'Bash'), stands('t1', 'Bash'), refused('t1', 'Bash'), answered('t1', false, 'ran')]],
  ['a call without a name that is not refused', [stands('t1'), begins()]],
])('ends a copy at once on %s', async (_name, steps) => {
  await brokeWith([first(), begins(), ...steps, { wait: 'never' }], 'call');
});

it('goes on after a refusal of a call it never saw', async () => {
  const w = make({ replies: [[first(), begins(), refused('t9', 'Bash'), words('a'), counted(1), done]] });
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  expect(w.broke).toEqual([]);
});

it.each<[string, Step[]]>([
  ['a refused sign-in', [failed(401)]],
  ['the third try to sign in', [retry(3)]],
  ['an allowance used up', [failed(429)]],
  ['another error', [failed(500)]],
])('breaks the wall where a reply ends in %s with a call standing', async (_name, after) => {
  await brokeWith([first(), begins(), calls('t1', 'Bash'), stands('t1', 'Bash'), ...after, { wait: 'never' }], 'call');
});

it('breaks the wall where a copy that was told to end goes with a call standing', async () => {
  const held: Held[] = [];
  const w = make({ replies: [[first(), begins(), calls('t1', 'Bash'), stands('t1', 'Bash'), words('a'), { wait: 'never' }]], deaf: true }, {}, held);
  const c = w.start();
  c.copy.say('made up');
  await vi.waitFor(() => expect(c.text()).toBe('a'), WAIT);
  const end = c.copy.end();
  held.find((h) => h.ms === KILL_AFTER_MS)!.run();
  await end;
  expect({ broke: w.broke, news: c.news }).toEqual({ broke: ['call'], news: [{ t: 'words', text: 'a' }] });
});

it('gives a standing call thirty seconds for its refusal', async () => {
  const held: Held[] = [];
  const w = make({ replies: [[first(), begins(), calls('t1', 'Bash'), stands('t1', 'Bash'), words('a'), { wait: 'never' }]], deaf: true }, {}, held);
  const c = w.start();
  c.copy.say('made up');
  await vi.waitFor(() => expect(c.text()).toBe('a'), WAIT);
  expect([CALL_MS, held.map((h) => h.ms)]).toEqual([30_000, [CALL_MS / 2]]);
  held[0]!.run();
  expect([w.broke, held.map((h) => h.ms)]).toEqual([[], [CALL_MS / 2, CALL_MS / 2]]);
  held[1]!.run();
  expect(w.broke).toEqual(['call']);
  await c.ended();
  await gone((await w.one()).pid);
});

it.each(['the time', 'the refusal'] as const)('keeps the wall where the Mac slept past that time and hears %s first', async (what) => {
  const held: Held[] = [];
  const w = make({ replies: [[first(), begins(), calls('t1', 'Bash'), stands('t1', 'Bash'), words('a'), { wait: 'go' }, refused('t1', 'Bash'), words('b'), counted(1), done]] }, {}, held);
  const c = w.start();
  c.copy.say('made up');
  await vi.waitFor(() => expect(c.text()).toBe('a'), WAIT);
  const late = (): void => held.filter((h) => !h.off).forEach((h) => h.run());
  if (what === 'the time') late();
  writeFileSync(join(w.dir, 'go'), '');
  await c.finished();
  if (what === 'the refusal') late();
  expect([w.broke, c.text(), held.map((h) => h.off)]).toEqual([[], 'ab', held.map((_, i) => what === 'the refusal' || i === 1)]);
});

it('takes that time back with the refusal', async () => {
  const held: Held[] = [];
  const w = make({ replies: [[first(), begins(), calls('t1', 'Bash'), stands('t1', 'Bash'), refused('t1', 'Bash'), words('a'), counted(1), done]] }, {}, held);
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  expect(held.filter((h) => h.ms === CALL_MS / 2).map((h) => h.off)).toEqual([true]);
});

it('wants a new first line for the next message', async () => {
  const w = make({ replies: [reply('a'), [begins(), words('b'), counted(1), done]] }, {}, []);
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  c.copy.say('made up');
  await c.ended();
  expect([w.broke, c.text()]).toEqual([['tools'], 'a']);
});

it('ends a copy whose list of tools holds what is no name', async () => {
  await brokeWith([first({ tools: ['Read', 3] }), begins(), words('a'), counted(1), done], 'tools');
});

it('hears nothing more after a break, not even of the same piece of output', async () => {
  const dir = fresh();
  const program = join(dir, 'program.sh');
  // Both first lines in one write: the second is good, and nobody may hear of it.
  const written = [first({ tools: ['Bash'] }), first()].map((step) => `'${JSON.stringify((step as { line: unknown }).line)}'`);
  writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' ${written.join(' ')}\nexec sleep 30\n`);
  chmodSync(program, 0o755);
  let seen = 0;
  const w = make(good, { program, aside: { folder: dir, url: 'http://127.0.0.1:1', key: 'made-up-key', seen: () => void seen++ } });
  const c = w.start();
  await c.ended();
  expect([seen, w.broke]).toEqual([0, ['tools']]);
});

/** Ends a group, which may be gone by then. */
const signalled = (pid: number): void => {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Gone already.
  }
};

it('cuts every copy before it says so, and each is told after that', async () => {
  const order: string[] = [];
  const w = make(
    { replies: [[{ wait: 'go' }, first({ tools: ['Bash'] }), { wait: 'never' }]], deaf: true },
    { log: () => order.push('log'), broke: () => order.push('broke'), kill: (pid) => (order.push('kill'), signalled(pid)) },
    [],
  );
  const copyOf = (name: string): Copy => w.port.start(name, OWN, () => order.push(`news ${name}`));
  copyOf('a');
  copyOf('b').say('made up');
  await vi.waitFor(() => expect([startedIn(w.dir).length, toldIn(w.dir).length]).toEqual([2, 1]), WAIT);
  w.open('go');
  await gone(...startedIn(w.dir).map((s) => s.pid));
  expect(order.slice(0, 6)).toEqual(['kill', 'kill', 'log', 'broke', 'news a', 'news b']);
});

it.each(['log', 'broke', 'news'] as const)('cuts every copy and tells each, where `%s` throws as the wall breaks', async (what) => {
  const heard: string[] = [];
  const thrown = (): never => {
    throw new Error('made up');
  };
  const w = make({ replies: [[{ wait: 'go' }, first({ tools: ['Bash'] }), { wait: 'never' }]], deaf: true }, what === 'news' ? {} : { [what]: thrown }, []);
  w.port.start('a', OWN, () => (what === 'news' ? thrown() : void heard.push('a')));
  w.port.start('b', OWN, () => void heard.push('b')).say('made up');
  await vi.waitFor(() => expect([startedIn(w.dir).length, toldIn(w.dir).length]).toEqual([2, 1]), WAIT);
  w.open('go');
  await gone(...startedIn(w.dir).map((s) => s.pid));
  expect(heard).toEqual(what === 'news' ? ['b'] : ['a', 'b']);
});

it('says the wall broke once, though the other copy goes with a call standing', async () => {
  const w = make({ replies: [[first(), begins(), calls('t1', 'Bash'), stands('t1', 'Bash'), words('a'), { wait: 'go' }, answered('t1', false, 'made up'), { wait: 'never' }]], deaf: true }, {}, []);
  const a = w.start();
  const b = w.start();
  a.copy.say('made up');
  b.copy.say('made up');
  await vi.waitFor(() => expect([a.text(), b.text()]).toEqual(['a', 'a']), WAIT);
  w.open('go');
  await a.ended();
  await b.ended();
  await gone(...startedIn(w.dir).map((s) => s.pid));
  expect([w.broke, w.log]).toEqual([['call'], ['the wall broke: call']]);
});

// --- what comes around the end

it('tells of a crash at once where the folder is not there', async () => {
  const w = make(good, { lead: () => ({ folder: join(base, 'no-such-folder'), session: SESSION }) });
  const c = w.start();
  expect(c.news).toEqual([]);
  await c.ended();
  expect(c.ends()).toEqual([{ t: 'ended', why: 'crash', until: null }]);
});

it('hears the output that comes after the process has exited', async () => {
  const w = make({ replies: [[first(), { outside: { line: wordsOf('late'), after: 300, stay: 400 } }, { exit: 0 }]] }, {}, []);
  const c = w.start();
  c.copy.say('made up');
  await c.ended();
  expect(c.news.map((x) => x.t)).toEqual(['words', 'ended']);
});

it('waits a second at the most for output that something outside holds open', async () => {
  const held: Held[] = [];
  const killed: number[] = [];
  const w = make({ replies: [[{ outside: { after: 0, stay: 30_000 } }, { exit: 0 }]] }, { kill: (pid) => void killed.push(pid) }, held);
  const c = w.start();
  c.copy.say('made up');
  await vi.waitFor(() => expect(held.map((h) => h.ms)).toEqual([1000]), WAIT);
  // What the program left behind was killed as it went; the number may be another's from then on.
  const at = (await w.one()).pid;
  expect([killed, c.news]).toEqual([[at], []]);
  void c.copy.end();
  held.find((h) => h.ms === KILL_AFTER_MS)!.run();
  expect(killed).toEqual([at]);
  held.find((h) => h.ms === 1000)!.run();
  expect(c.news).toEqual([]);
});

it('tells of the end a second after the exit, where something outside holds the output open', async () => {
  const held: Held[] = [];
  const w = make({ replies: [[{ outside: { after: 0, stay: 30_000 } }, { exit: 0 }]] }, {}, held);
  const c = w.start();
  c.copy.say('made up');
  await vi.waitFor(() => expect(held.map((h) => h.ms)).toEqual([1000]), WAIT);
  expect(c.news).toEqual([]);
  held[0]!.run();
  expect(c.ends()).toEqual([{ t: 'ended', why: 'crash', until: null }]);
});

it('starts nothing, and says why, where the path of the program holds "="', () => {
  const dir = join(fresh(), 'a=b');
  mkdirSync(dir);
  const program = join(dir, 'program.sh');
  writeFileSync(program, '#!/bin/sh\n');
  chmodSync(program, 0o755);
  const w = make(good, { program });
  expect(() => w.start()).toThrow();
  expect(w.log).toEqual(['the program cannot be started: its path holds "="']);
});

it('forgets the time of an allowance when the reply has ended well', async () => {
  const soon = line({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Date.UTC(2030, 0, 2) / 1000 } });
  const w = make({ replies: [[first(), soon, done], [first(), failed(429)]] });
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  c.copy.say('made up');
  await c.ended();
  expect(c.ends()).toEqual([{ t: 'ended', why: 'used-up', until: null }]);
});

it('counts a message once, a late count not at all, and nothing below zero', async () => {
  const w = make({ replies: [[first(), begins(-3, 2, 0), counted(2), counted(5), begins(), done], [first(), counted(9), done]] });
  const c = w.start();
  c.copy.say('made up');
  await c.finished();
  c.copy.say('made up');
  await c.finished(2);
  expect(c.news.filter((x) => x.t === 'used')).toEqual([{ t: 'used', written: 2, read: 0, fresh: 0, out: 2 }]);
});

it('watches a call of a copy that has been told to end', async () => {
  const w = make({ replies: [[first(), begins(), words('a'), { wait: 'go' }, calls('t1', 'Bash'), answered('t1', false, 'made up'), { wait: 'never' }]], deaf: true }, {}, []);
  const c = w.start();
  c.copy.say('made up');
  await vi.waitFor(() => expect(c.text()).toBe('a'), WAIT);
  const end = c.copy.end();
  w.open('go');
  await end;
  await gone((await w.one()).pid);
  expect({ broke: w.broke, news: c.news }).toEqual({ broke: ['call'], news: [{ t: 'words', text: 'a' }] });
});

it('ends every copy when the wall breaks in one, and starts none after that', async () => {
  const w = make({ replies: [[{ wait: 'go' }, first(), begins(), calls('t1', 'Bash'), answered('t1', false, 'made up'), { wait: 'never' }]], deaf: true }, {}, []);
  const a = w.start();
  const b = w.start();
  b.copy.say('made up');
  await vi.waitFor(() => expect([startedIn(w.dir).length, toldIn(w.dir).length]).toEqual([2, 1]), WAIT);
  w.open('go');
  await a.ended();
  await b.ended();
  await gone(...startedIn(w.dir).map((s) => s.pid));
  expect(w.broke).toEqual(['call']);
  expect(() => w.start()).toThrow();
});

// --- what is on the disk

it('leaves no file that holds a word of what a copy was told', async () => {
  const w = make({ ...good, look: ['MADEUPMARK'] });
  const c = w.start();
  c.copy.say('before MADEUPMARK after');
  await c.finished();
  await c.copy.end();
  expect(toldIn(w.dir)).toEqual([{ length: 23, has: [true] }]);
  const files = readdirSync(w.dir).filter((f) => f !== 'stand-in.json' && existsSync(join(w.dir, f)));
  for (const f of files) expect(readFileSync(join(w.dir, f), 'utf8')).not.toContain('MADEUPMARK');
});
