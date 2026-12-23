// Everything here is made up and lives under the temporary folder. HOME and the adapters folder point there too,
// so no real list, spool or adapter of this Mac is ever read.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const KEEPER = join(import.meta.dirname, 'keeper.ts');
const PATH = '/usr/bin:/bin';
const WAIT_MS = 25_000;

const base = mkdtempSync(join(tmpdir(), 'keeper-'));
let n = 0;
const fresh = (): string => {
  const d = join(base, `d-${n++}`);
  mkdirSync(d);
  return d;
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// Every process a case starts is written down here, so that a failed case leaves none running.
const keepers: ChildProcess[] = [];
const pidFiles: string[] = [];

function readPids(file: string): number[] | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as number[];
  } catch {
    return undefined;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const ended = (p: ChildProcess): boolean => p.exitCode !== null || p.signalCode !== null;

afterEach(async () => {
  for (const p of keepers.splice(0)) {
    if (ended(p)) continue;
    p.kill('SIGTERM');
    for (let i = 0; i < 40 && !ended(p); i++) await sleep(50);
    p.kill('SIGKILL');
  }
  for (const file of pidFiles.splice(0)) {
    for (const pid of readPids(file) ?? []) {
      if (alive(pid)) process.kill(pid, 'SIGKILL');
    }
  }
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(repo: string, ...args: string[]): string {
  const r = spawnSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t', '-c', 'commit.gpgsign=false', ...args], {
    env: { PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

const commit = (repo: string): string => {
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'made up');
  return git(repo, 'rev-parse', 'refs/heads/main');
};

function makeRepo(): string {
  const repo = fresh();
  git(repo, 'init', '-q', '-b', 'main');
  commit(repo);
  return repo;
}

// A made-up adapter. `heavy` and `build` are statements run first in those two calls of a build.
function adapter(root: string, id: string, o: { name?: string; heavy?: string; build?: string } = {}): void {
  mkdirSync(join(root, id), { recursive: true });
  const text = [
    "import { execFileSync, spawn } from 'node:child_process';",
    "import { writeFileSync } from 'node:fs';",
    "export const SPOOL = '/made-up/unused';",
    "export const defaultRepo = '/made-up/unused';",
    "export const timeZone = 'UTC';",
    'export const MARKER_FOLDERS = [];',
    'export const HEAVY_ACTIONS = [];',
    'export const heavyOn = () => false;',
    'export const heavyGroup = () => null;',
    'export const heavyText = async () => null;',
    'export const heavyPins = async () => null;',
    'export const heavy = async () => {',
    o.heavy ?? '',
    '  return { entries: [], leaveOut: new Set() };',
    '};',
    'export function build({ repo, now }) {',
    o.build ?? '',
    "  const env = { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };",
    "  const commit = execFileSync('/usr/bin/git', ['-C', repo, 'rev-parse', 'refs/heads/main'], { env, encoding: 'utf8' }).trim();",
    '  const display = {',
    '    format: 1,',
    `    project: { id: ${JSON.stringify(id)}, name: ${JSON.stringify(o.name ?? 'Made up')} },`,
    '    built: { commit, at: now.toISOString() },',
    "    vocab: { group: 'Part', groups: 'Parts', coordinator: 'Keeper', answerPlace: 'here', looseGroup: 'Other' },",
    '    groups: [], items: [], decided: [], usage: null,',
    '  };',
    '  return { display, news: { snapshot: null, lines: [] } };',
    '}',
    '',
  ].join('\n');
  writeFileSync(join(root, id, 'index.ts'), text);
}

interface Made { id: string; repo: string; spool: string }
const made = (id: string): Made => ({ id, repo: makeRepo(), spool: fresh() });
const listLines = (p: Made, spool = true): string[] => [`project.${p.id}.repo=${p.repo}`, ...(spool ? [`project.${p.id}.spool=${p.spool}`] : [])];
const HEAD = ['format=1', 'user=someone', 'rules_page=/made-up/rules.md', 'managed_settings=/made-up/managed.json'];
const display = (p: Made): string => join(p.spool, 'spool', 'display.json');

function builtFrom(p: Made): string | undefined {
  try {
    return (JSON.parse(readFileSync(display(p), 'utf8')) as { built: { commit: string } }).built.commit;
  } catch {
    return undefined;
  }
}

function mac(projects: readonly string[][]) {
  const home = fresh();
  const adapters = fresh();
  const list = join(fresh(), 'machine.list');
  writeFileSync(list, [...HEAD, ...projects.flat(), ''].join('\n'));
  const env: NodeJS.ProcessEnv = { HOME: home, USER: 'someone', PATH, WIDEAWAKE_ADAPTERS: adapters };
  return { home, adapters, list, env };
}

function start(m: { list: string; env: NodeJS.ProcessEnv }, node = process.execPath) {
  const proc = spawn(node, [KEEPER, '--list', m.list], { env: m.env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 90_000 });
  keepers.push(proc);
  const k = { proc, out: '', err: '' };
  proc.stdout.setEncoding('utf8').on('data', (s: string) => (k.out += s));
  proc.stderr.setEncoding('utf8').on('data', (s: string) => (k.err += s));
  return k;
}
type Keeper = ReturnType<typeof start>;

async function until(k: Keeper, done: () => boolean, what: string): Promise<void> {
  const end = Date.now() + WAIT_MS;
  while (!done()) {
    if (ended(k.proc)) throw new Error(`the keeper ended (${k.proc.exitCode ?? k.proc.signalCode}) before ${what}\n${k.err}`);
    if (Date.now() > end) throw new Error(`no ${what}\n${k.out}${k.err}`);
    await sleep(50);
  }
}

// The log without its times.
const lines = (k: Keeper): string[] => k.out.split('\n').filter((l) => l !== '').map((l) => l.slice(l.indexOf(' ') + 1));

async function stop(k: Keeper, signal: 'SIGTERM' | 'SIGINT' | 'SIGHUP' = 'SIGTERM'): Promise<{ code: number | null; ms: number }> {
  const from = performance.now();
  const gone = new Promise<number | null>((resolve) => (ended(k.proc) ? resolve(k.proc.exitCode) : k.proc.once('exit', resolve)));
  k.proc.kill(signal);
  const code = await Promise.race([gone, sleep(5000).then(() => -1)]);
  return { code, ms: performance.now() - from };
}

it('builds at the start, and again after a commit on main', async () => {
  const alpha = made('alpha');
  const m = mac([listLines(alpha)]);
  adapter(m.adapters, 'alpha');
  const first = git(alpha.repo, 'rev-parse', 'refs/heads/main');
  const k = start(m);
  await until(k, () => lines(k).length === 2, 'first build');
  expect(builtFrom(alpha)).toBe(first);
  const second = commit(alpha.repo);
  await until(k, () => lines(k).length === 3, 'second build');
  expect(builtFrom(alpha)).toBe(second);
  expect(lines(k)).toEqual(['serves alpha', `built alpha ${first.slice(0, 12)}`, `built alpha ${second.slice(0, 12)}`]);
  // Each line is the ISO time, a space, and what was done.
  for (const line of k.out.trimEnd().split('\n')) expect(line).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z (serves alpha$|built )/);
  expect(k.err).toBe('');
  expect((await stop(k)).code).toBe(0);
});

it('leaves out a project with no spool, and one with no adapter', async () => {
  const alpha = made('alpha');
  const unspooled = made('unspooled');
  const bare = made('bare');
  const later = made('later');
  const m = mac([listLines(alpha), listLines(unspooled, false), listLines(bare)]);
  adapter(m.adapters, 'alpha');
  adapter(m.adapters, 'unspooled');
  adapter(m.adapters, 'later');
  const k = start(m);
  await until(k, () => builtFrom(alpha) !== undefined, 'first build');
  // The list is read once: a project added now is not served.
  writeFileSync(m.list, [...HEAD, ...listLines(alpha), ...listLines(later), ''].join('\n'));
  // A second look, so that "once" is more than one look.
  const second = commit(alpha.repo);
  await until(k, () => builtFrom(alpha) === second, 'second build');
  await until(k, () => lines(k).length === 4, 'fourth line');
  expect(lines(k).filter((l) => l === 'left out bare: no adapter')).toHaveLength(1);
  expect(lines(k).filter((l) => !l.startsWith('built alpha '))).toEqual(['left out bare: no adapter', 'serves alpha']);
  for (const p of [unspooled, bare, later]) expect(readdirSync(p.spool)).toEqual([]);
  expect((await stop(k)).code).toBe(0);
});

it('refuses a list others can write, a second argument, and WIDEAWAKE_SPOOL', () => {
  const alpha = made('alpha');
  const m = mac([listLines(alpha)]);
  adapter(m.adapters, 'alpha');
  const good = readFileSync(m.list, 'utf8');
  const run = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
    spawnSync(process.execPath, [KEEPER, ...args], { env: { ...m.env, ...extra }, encoding: 'utf8', timeout: 15_000 });
  const refusedList = (path: string): void => {
    const r = run(['--list', path]);
    expect({ status: r.status, stderr: r.stderr, stdout: r.stdout }).toEqual({ status: 2, stderr: 'machine list refused\n', stdout: '' });
  };

  for (const mode of [0o664, 0o646]) {
    chmodSync(m.list, mode);
    refusedList(m.list);
  }
  chmodSync(m.list, 0o600);
  // An unknown format, a problem in the text, and no file at all.
  for (const text of [good.replace('format=1', 'format=2'), `${good}surprise=1\n`]) {
    writeFileSync(m.list, text);
    refusedList(m.list);
  }
  writeFileSync(m.list, good);
  refusedList(join(base, 'missing.list'));

  for (const args of [[], ['--list'], [m.list], ['--list', m.list, 'extra'], ['--list', m.list, '--list', m.list]]) {
    const r = run(args);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/^[^\n]*--list[^\n]*\n$/);
  }
  const r = run(['--list', m.list], { WIDEAWAKE_SPOOL: fresh() });
  expect(r.status).toBe(2);
  expect(r.stderr).toMatch(/^[^\n]*WIDEAWAKE_SPOOL[^\n]*\n$/);

  expect(readdirSync(alpha.spool)).toEqual([]);
  expect(readdirSync(m.home)).toEqual([]);
});

it('names at the start the projects it serves, in the order of the list', async () => {
  const beta = made('beta');
  const alpha = made('alpha');
  const m = mac([listLines(beta), listLines(alpha)]);
  adapter(m.adapters, 'alpha');
  adapter(m.adapters, 'beta');
  const k = start(m);
  await until(k, () => lines(k).length === 3, 'three lines');
  expect(lines(k)[0]).toBe('serves beta, alpha');
  expect((await stop(k)).code).toBe(0);
});

it('says so when it serves no project', async () => {
  const bare = made('bare');
  const m = mac([listLines(bare)]);
  const k = start(m);
  await until(k, () => lines(k).length === 2, 'two lines');
  expect(lines(k)).toEqual(['left out bare: no adapter', 'serves no project']);
  expect((await stop(k)).code).toBe(0);
});

// The signal comes from inside, right after the line is written, so it always falls into the gap between a line and what follows it.
it.each(['left out bare: no adapter', 'serves no project'])('ends with 0 when it is told to stop right after "%s"', async (line) => {
  const m = mac([listLines(made('bare'))]);
  const atLine = `const w = process.stdout.write.bind(process.stdout);
    process.stdout.write = (text, ...rest) => {
      const ok = w(text, ...rest);
      if (String(text).includes(${JSON.stringify(line)})) process.kill(process.pid, 'SIGTERM');
      return ok;
    };`;
  const k = start({ ...m, env: { ...m.env, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(atLine)}` } });
  const end = Date.now() + WAIT_MS;
  while (!ended(k.proc) && Date.now() < end) await sleep(50);
  expect({ code: k.proc.exitCode, signal: k.proc.signalCode, err: k.err }).toEqual({ code: 0, signal: null, err: '' });
  expect(lines(k)).toContain(line);
});

// Two that share a spool would each undo the other's display for ever.
async function sharedSpool(spools: () => [string, string]): Promise<void> {
  const [first, second] = spools();
  const alpha = { ...made('alpha'), spool: first };
  const beta = { ...made('beta'), spool: second };
  const m = mac([listLines(alpha), listLines(beta)]);
  adapter(m.adapters, 'alpha');
  adapter(m.adapters, 'beta');
  const commitOfAlpha = git(alpha.repo, 'rev-parse', 'refs/heads/main');
  // Two repositories made in the same second hold the same commit, which would hide the undoing.
  commit(beta.repo);
  const k = start(m);
  await until(k, () => lines(k).length >= 3, 'three lines');
  expect(lines(k)).toEqual(['left out beta: alpha has its spool', 'serves alpha', `built alpha ${commitOfAlpha.slice(0, 12)}`]);
  expect((await stop(k)).code).toBe(0);
}

it('leaves out a second project with the same spool, one that is not there yet', () =>
  sharedSpool(() => {
    const spool = join(fresh(), 'not-yet');
    return [spool, spool];
  }));

it('leaves out a second project whose spool is a link to the first one', () =>
  sharedSpool(() => {
    const spool = fresh();
    const link = join(fresh(), 'link');
    symlinkSync(spool, link);
    return [spool, link];
  }));

// Asked of the disk: some tell two cases of a letter apart, and there they are two folders.
const caseBlind = ((): boolean => {
  const d = fresh();
  mkdirSync(join(d, 'case'));
  return existsSync(join(d, 'CASE'));
})();

it.skipIf(!caseBlind)('leaves out a second project whose spool is the first one in another letter case', () =>
  sharedSpool(() => {
    const root = fresh();
    mkdirSync(join(root, 'shared'));
    return [join(root, 'shared'), join(root, 'SHARED')];
  }));

it('leaves out a second project whose spool is the first one with a slash at the end, not there yet', () =>
  sharedSpool(() => {
    const spool = join(fresh(), 'not-yet');
    return [spool, `${spool}/`];
  }));

// The display is in the folder `spool` inside each, so that folder is the one that must not be shared.
it('leaves out a second project whose inner spool folder is a link to the first one', () =>
  sharedSpool(() => {
    const first = fresh();
    const second = fresh();
    mkdirSync(join(first, 'spool'));
    symlinkSync(join(first, 'spool'), join(second, 'spool'));
    return [first, second];
  }));

it('ends with 1 when its Node is gone', async () => {
  const alpha = made('alpha');
  const m = mac([listLines(alpha)]);
  adapter(m.adapters, 'alpha');
  const first = git(alpha.repo, 'rev-parse', 'refs/heads/main');
  const root = fresh();
  mkdirSync(join(root, 'bin'));
  mkdirSync(join(root, 'lib'));
  const node = join(root, 'bin', 'node');
  copyFileSync(process.execPath, node);
  // A Node built as a small program and a library looks for that library beside itself, so it is linked there.
  const lib = join(dirname(realpathSync(process.execPath)), '..', 'lib');
  if (existsSync(lib)) {
    for (const name of readdirSync(lib).filter((f) => f.startsWith('libnode'))) symlinkSync(join(lib, name), join(root, 'lib', name));
  }
  const probe = spawnSync(node, ['--version'], { env: m.env, encoding: 'utf8', timeout: 15_000 });
  expect({ status: probe.status, stdout: probe.stdout }).toEqual({ status: 0, stdout: `${process.version}\n` });

  const k = start(m, node);
  await until(k, () => lines(k).some((l) => l.startsWith('built alpha ')), 'first build');
  rmSync(node);
  commit(alpha.repo);
  await vi.waitFor(() => expect([ended(k.proc), k.proc.stdout.readableEnded]).toEqual([true, true]), { timeout: 25_000, interval: 50 });
  expect(k.proc.exitCode).toBe(1);
  expect(lines(k)).toEqual(['serves alpha', `built alpha ${first.slice(0, 12)}`, 'ends: its Node is gone']);
});

it('refuses an adapters folder that is not absolute', () => {
  const alpha = made('alpha');
  const m = mac([listLines(alpha)]);
  for (const folder of ['made-up/adapters', '']) {
    const r = spawnSync(process.execPath, [KEEPER, '--list', m.list], {
      cwd: fresh(),
      env: { ...m.env, WIDEAWAKE_ADAPTERS: folder },
      encoding: 'utf8',
      timeout: 15_000,
    });
    expect({ status: r.status, stderr: r.stderr, stdout: r.stdout }).toEqual({
      status: 2,
      stderr: 'keeper: WIDEAWAKE_ADAPTERS must be an absolute folder\n',
      stdout: '',
    });
  }
  expect(readdirSync(alpha.spool)).toEqual([]);
});

// The place of the failure in the code is printed first, and the message names a path: neither is the reason.
it('gives the error of a build that broke as the reason, with no path', async () => {
  const alpha = made('alpha');
  const m = mac([listLines(alpha)]);
  adapter(m.adapters, 'alpha');
  mkdirSync(display(alpha), { recursive: true });
  const k = start(m);
  await until(k, () => lines(k).some((l) => l.startsWith('not built alpha: ')), 'a reason');
  const reason = lines(k).find((l) => l.startsWith('not built alpha: '))!;
  expect(reason).toMatch(/^not built alpha: Error: E[A-Z]+: /);
  expect(reason).not.toMatch(/[/'"]/);
  expect((await stop(k)).code).toBe(0);
});

// A build that stays, with a process of its own as a build has its git. Both give up by themselves after 30 seconds.
async function signalMidBuild(signal: 'SIGTERM' | 'SIGINT' | 'SIGHUP'): Promise<void> {
  const alpha = made('alpha');
  const m = mac([listLines(alpha)]);
  const pidFile = join(fresh(), 'pids.json');
  pidFiles.push(pidFile);
  adapter(m.adapters, 'alpha', {
    heavy: [
      "  const own = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'inherit' });",
      `  writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify([process.pid, own.pid]));`,
      '  await new Promise((resolve) => setTimeout(resolve, 30000));',
    ].join('\n'),
  });
  const k = start(m);
  await until(k, () => readPids(pidFile) !== undefined, 'build in progress');
  const pids = readPids(pidFile)!;
  expect(pids.map(alive)).toEqual([true, true]);
  const { code, ms } = await stop(k, signal);
  expect(code).toBe(0);
  expect(ms).toBeLessThan(1000);
  await vi.waitFor(() => expect(pids.map(alive)).toEqual([false, false]), { timeout: 2000 });
  expect(existsSync(display(alpha))).toBe(false);
}

it('SIGTERM in the middle of a build ends the program with 0 and leaves no child', () => signalMidBuild('SIGTERM'));

it('SIGINT in the middle of a build ends the program with 0 and leaves no child', () => signalMidBuild('SIGINT'));

it('SIGHUP in the middle of a build ends the program with 0 and leaves no child', () => signalMidBuild('SIGHUP'));

it('says why a display was refused, and why a build failed', async () => {
  const alpha = made('alpha');
  const beta = made('beta');
  const m = mac([listLines(alpha), listLines(beta)]);
  // Digits enough to read as a phone number, which no display may hold.
  adapter(m.adapters, 'alpha', { name: `Made up ${'0'.repeat(10)}` });
  adapter(m.adapters, 'beta', { build: "  throw new Error('made up fault');" });
  const k = start(m);
  await until(k, () => lines(k).length === 3, 'two reasons');
  expect(lines(k)).toEqual([
    'serves alpha, beta',
    'not built alpha: refused: project.name phone',
    "not built beta: could not read the project's records: Error",
  ]);
  expect((await stop(k)).code).toBe(0);
});

it('hands the child only the four settings named', async () => {
  const alpha = made('alpha');
  const m = mac([listLines(alpha)]);
  const seen = join(fresh(), 'env.json');
  adapter(m.adapters, 'alpha', { build: `  writeFileSync(${JSON.stringify(seen)}, JSON.stringify(process.env));` });
  const k = start({ list: m.list, env: { ...m.env, PATH: `${PATH}:/made-up/bin`, MADE_UP_SETTING: 'x', LANG: 'C' } });
  await until(k, () => builtFrom(alpha) !== undefined, 'build');
  const env = JSON.parse(readFileSync(seen, 'utf8')) as Record<string, string>;
  // The system adds the first to any process. The build command sets the second for itself.
  delete env['__CF_USER_TEXT_ENCODING'];
  delete env['WIDEAWAKE_SPOOL'];
  expect(env).toEqual({ HOME: m.home, USER: 'someone', PATH, WIDEAWAKE_ADAPTERS: m.adapters });
  expect((await stop(k)).code).toBe(0);
});

it('keeps building when nobody reads its log', async () => {
  const alpha = made('alpha');
  const m = mac([listLines(alpha)]);
  adapter(m.adapters, 'alpha');
  const k = start(m);
  k.proc.stdout.destroy();
  await until(k, () => builtFrom(alpha) !== undefined, 'first build');
  const second = commit(alpha.repo);
  await until(k, () => builtFrom(alpha) === second, 'second build');
  expect((await stop(k)).code).toBe(0);
});

// The function that runs a build's child, with a limit short enough to wait for.
describe('runChild', () => {
  const run = async (script: string, limitMs = 10_000, command = process.execPath) => {
    const { runChild } = await import('./keeper.ts');
    return runChild(command, ['-e', script], { HOME: fresh(), PATH }, limitMs);
  };
  const pidsIn = (): string => {
    const file = join(fresh(), 'pids.json');
    pidFiles.push(file);
    return file;
  };
  // A child that starts a process of its own, writes both down and stays. `own` are that process's spawn options.
  const stays = (file: string, own: string): string =>
    `const own = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], ${own});
     require('node:fs').writeFileSync(${JSON.stringify(file)}, JSON.stringify([process.pid, own.pid]));
     setTimeout(() => {}, 30000);`;

  it('is ok when the child ends with 0', async () => {
    expect(await run('process.stderr.write("a remark")')).toEqual({ ok: true });
  });

  it('takes the first line of the error output, else of the output, at most 300 characters', async () => {
    expect(await run('console.log("out"); console.error("first"); console.error("second"); process.exitCode = 1')).toEqual({ ok: false, reason: 'first' });
    expect(await run('console.log("out"); console.log("more"); process.exitCode = 1')).toEqual({ ok: false, reason: 'out' });
    expect(await run('console.error("y".repeat(500)); process.exitCode = 1')).toEqual({ ok: false, reason: 'y'.repeat(300) });
    expect(await run('process.exitCode = 3')).toEqual({ ok: false, reason: 'ended with 3' });
  });

  it('shows control characters of the reason as text', async () => {
    const script = 'process.stderr.write(String.fromCharCode(27) + "[2Jx" + String.fromCharCode(7)); process.exitCode = 1';
    expect(await run(script)).toEqual({ ok: false, reason: '\\u{1b}[2Jx\\u{7}' });
  });

  it('takes the line that names the error, cut before its first quote mark', async () => {
    const thrown = (error: string) => run(`throw ${error}`);
    expect(await thrown('new Error("made up fault")')).toEqual({ ok: false, reason: 'Error: made up fault' });
    expect(await thrown('new TypeError("cannot read \'made-up\' of it")')).toEqual({ ok: false, reason: 'TypeError: cannot read' });
    expect(await thrown('new RangeError(\'bad "made-up" value\')')).toEqual({ ok: false, reason: 'RangeError: bad' });
    // The word must begin the line.
    expect(await run('console.error("first"); console.error("no Error: here"); process.exitCode = 1')).toEqual({ ok: false, reason: 'first' });
  });

  // It could hold files or a lock that the next build needs.
  it('leaves nothing of its group running after a child that ended well', async () => {
    const file = pidsIn();
    const script = `const own = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
       require('node:fs').writeFileSync(${JSON.stringify(file)}, JSON.stringify([own.pid]));
       own.unref();`;
    expect(await run(script)).toEqual({ ok: true });
    await vi.waitFor(() => expect(readPids(file)!.map(alive)).toEqual([false]), { timeout: 2000 });
  }, 15_000);

  it('settles when the child cannot be started', async () => {
    expect(await run('', 10_000, join(base, 'no-such-program'))).toEqual({ ok: false, reason: 'the build could not be started' });
  });

  it('settles when the child dies by a signal', async () => {
    expect(await run('process.kill(process.pid, "SIGKILL")')).toEqual({ ok: false, reason: 'ended by SIGKILL' });
  });

  it('kills the child and what it started at the limit', async () => {
    const file = pidsIn();
    expect(await run(stays(file, "{ stdio: 'inherit' }"), 2000)).toEqual({ ok: false, reason: 'took too long' });
    const pids = readPids(file)!;
    await vi.waitFor(() => expect(pids.map(alive)).toEqual([false, false]), { timeout: 2000 });
  }, 15_000);

  it('does not wait out the limit for a child that has ended, and kills what still holds its output', async () => {
    const file = pidsIn();
    const script = `const own = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'inherit' });
       require('node:fs').writeFileSync(${JSON.stringify(file)}, JSON.stringify([own.pid]));
       own.unref();`;
    expect(await run(script, 8000)).toEqual({ ok: true });
    await vi.waitFor(() => expect(readPids(file)!.map(alive)).toEqual([false]), { timeout: 2000 });
  }, 15_000);

  // The process of its own leads another group, so the kill misses it, and it keeps both outputs open.
  it('settles when something it started still holds its output open after the kill', async () => {
    const file = pidsIn();
    expect(await run(stays(file, "{ stdio: 'inherit', detached: true }"), 2000)).toEqual({ ok: false, reason: 'took too long' });
    const [child, own] = readPids(file)!;
    await vi.waitFor(() => expect(alive(child!)).toBe(false), { timeout: 2000 });
    expect(alive(own!)).toBe(true);
  }, 15_000);
});

it('builds at the start though the display is from main already, and says nothing of it', async () => {
  const alpha = made('alpha');
  const m = mac([listLines(alpha)]);
  adapter(m.adapters, 'alpha');
  const first = git(alpha.repo, 'rev-parse', 'refs/heads/main');
  const builtAt = (): string => (JSON.parse(readFileSync(display(alpha), 'utf8')) as { built: { at: string } }).built.at;
  const k = start(m);
  await until(k, () => lines(k).length === 2, 'first build');
  await stop(k);
  const before = builtAt();
  const again = start(m);
  await until(again, () => builtAt() !== before, 'build at the start');
  expect(builtFrom(alpha)).toBe(first);
  await sleep(500);
  expect(lines(again)).toEqual(['serves alpha']);
  expect((await stop(again)).code).toBe(0);
});
