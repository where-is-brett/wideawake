// The program itself, on made-up lists under the temporary folder. No row switches a chat on with certificates and a
// site: nothing here reaches a keychain, the net or a model's program. HOME and the adapters folder point into the
// temporary folder too.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ender } from './keeper.ts';

const ROOT = join(import.meta.dirname, '..');
const PATH = '/usr/bin:/bin';
const WAIT_MS = 25_000;
/** Past the next look at the files of the spool. */
const AGAIN_MS = 12_000;

const base = mkdtempSync(join(tmpdir(), 'keeper-chat-'));
let n = 0;
const fresh = (): string => {
  const d = join(base, `d-${n++}`);
  mkdirSync(d);
  return d;
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const keepers: ChildProcess[] = [];
const ended = (p: ChildProcess): boolean => p.exitCode !== null || p.signalCode !== null;
afterEach(async () => {
  for (const p of keepers.splice(0)) {
    if (ended(p)) continue;
    p.kill('SIGTERM');
    for (let i = 0; i < 40 && !ended(p); i++) await sleep(50);
    p.kill('SIGKILL');
  }
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(repo: string, ...args: string[]): string {
  const r = spawnSync('/usr/bin/git', args, { cwd: repo, env: { PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function mac(o: { live?: string; site?: boolean; program?: string } = {}) {
  const repo = fresh();
  git(repo, 'init', '-q', '-b', 'main', '--template=');
  git(repo, 'config', 'user.name', 't');
  git(repo, 'config', 'user.email', 't@example.invalid');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'made up');
  const spool = fresh();
  const adapters = fresh();
  mkdirSync(join(adapters, 'p'));
  writeFileSync(join(adapters, 'p', 'index.ts'), [
    "import { execFileSync } from 'node:child_process';",
    "export const timeZone = 'UTC';",
    'export function build({ repo, now }) {',
    "  const commit = execFileSync('/usr/bin/git', ['rev-parse', 'refs/heads/main'], { cwd: repo, encoding: 'utf8' }).trim();",
    "  const display = { format: 1, project: { id: 'p', name: 'Made up' }, built: { commit, at: now.toISOString() },",
    "    vocab: { group: 'Part', groups: 'Parts', coordinator: 'Keeper', answerPlace: 'here', looseGroup: 'Other' },",
    '    groups: [], items: [], decided: [], usage: null };',
    "  return { display, news: { snapshot: null, lines: [] } };",
    '}',
    '',
  ].join('\n'));
  if (o.live !== undefined) {
    mkdirSync(join(spool, 'spool'));
    writeFileSync(join(spool, 'spool', 'live'), o.live);
  }
  const list = join(fresh(), 'machine.list');
  writeFileSync(list, [
    'format=1', 'user=someone', 'rules_page=/made-up/rules.md', 'managed_settings=/made-up/managed.json',
    `project.p.repo=${repo}`, `project.p.spool=${spool}`, ...(o.site === false ? [] : ['project.p.site=dash.example.test']), '',
  ].join('\n'));
  const env: NodeJS.ProcessEnv = { HOME: fresh(), USER: 'someone', PATH, WIDEAWAKE_ADAPTERS: adapters, WIDEAWAKE_PROGRAM: o.program ?? join(base, 'no-program') };
  const file = (name: string): string => join(spool, 'spool', name);
  return { list, env, file };
}

function start(m: { list: string; env: NodeJS.ProcessEnv }, tree = ROOT) {
  const proc = spawn(process.execPath, [join(tree, 'mac', 'keeper.ts'), '--list', m.list], { env: m.env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 90_000 });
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

/** The log without its times, and without what the builds say. */
const lines = (k: Keeper): string[] => k.out.split('\n').filter(Boolean).map((line) => line.slice(line.indexOf(' ') + 1)).filter((line) => !line.startsWith('built '));
const built = (m: ReturnType<typeof mac>): boolean => existsSync(m.file('display.json'));

/** That it ends without waiting for anything is held below, by the end's own calls. */
async function stop(k: Keeper): Promise<void> {
  k.proc.kill('SIGTERM');
  while (!ended(k.proc)) await sleep(20);
  expect(k.proc.exitCode).toBe(0);
}

describe('the program', () => {
  it('makes and says nothing of a chat where none is switched on', async () => {
    const m = mac();
    const k = start(m);
    await until(k, () => built(m), 'build');
    await sleep(AGAIN_MS);
    expect(lines(k)).toEqual(['serves p']);
    expect([existsSync(m.file('live-record')), existsSync(m.file('live-usage.json')), k.err]).toEqual([false, false, '']);
    await stop(k);
  });

  it.each([
    ['an adapter without certificates', {}, 'p: no chat: the adapter gives no certificates'],
    ['a project without a site', { site: false }, 'p: no chat: the machine\'s list gives no site'],
  ])('has no chat for %s, says so once and builds', async (_name, o, said) => {
    const m = mac({ live: 'on\n', ...o });
    const k = start(m);
    await until(k, () => built(m) && lines(k).includes(said), 'build and line');
    await sleep(AGAIN_MS);
    expect(lines(k)).toEqual(['serves p', said]);
    expect([existsSync(m.file('live-record')), k.err]).toEqual([false, '']);
  });

  it('builds on where the chat\'s part cannot be loaded, and says so once', async () => {
    const tree = fresh();
    // All but `core`, from which the chat reads a file as it is loaded.
    for (const part of ['mac', 'format', 'machine', 'heavy', 'guard', 'package.json']) cpSync(join(ROOT, part), join(tree, part), { recursive: true });
    const m = mac({ live: 'on\n' });
    const k = start(m, tree);
    await until(k, () => built(m) && lines(k).length > 1, 'build and line');
    await sleep(AGAIN_MS);
    expect(lines(k)).toEqual(['serves p', 'the chat\'s part cannot be loaded']);
  });

  it('refuses a model\'s program that is not named by an absolute path', async () => {
    const k = start(mac({ program: 'bin/claude' }));
    while (!ended(k.proc)) await sleep(20);
    expect([k.proc.exitCode, k.err, k.out]).toEqual([2, 'keeper: WIDEAWAKE_PROGRAM must be an absolute path\n', '']);
  });

  it('names the keychain tool and the tool that keeps the Mac awake by their whole paths', () => {
    const source = readFileSync(join(ROOT, 'mac', 'keeper.ts'), 'utf8');
    expect(source).toContain('security: \'/usr/bin/security\'');
    expect(source).toContain('caffeinate: \'/usr/bin/caffeinate\'');
  });

  it('is what brings the chat: nothing the installed command imports, not even a type, leads to it', () => {
    /** Every file of this repository that the imports lead to from this one, itself among them. */
    const reached = (from: string): string[] => {
      const files = new Set([from]);
      // A Set gives what is added to it while it is walked.
      for (const file of files) {
        for (const [, to] of readFileSync(join(ROOT, file), 'utf8').matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"](\.[^'"\n]+\.m?[jt]s)['"]/g)) files.add(join(file, '..', to!));
      }
      return [...files];
    };
    const chat = (file: string): boolean => file.startsWith('mac/live/');
    expect(reached('mac/keeper.ts')).toContain('mac/live/wall.ts');
    const installed = reached('package/bin.ts');
    expect(installed).toContain('mac/rebuild.ts');
    expect(installed.filter(chat)).toEqual([]);
  });
});

describe('the end of the program', () => {
  function world(on: boolean | null) {
    const done: string[] = [];
    let timer: { ms: number; run: () => void } | null = null;
    let closed = (): void => {};
    const chats = on === null ? null : {
      on: () => on,
      close: () => {
        done.push('close');
        return new Promise<void>((resolve) => (closed = resolve));
      },
    };
    const end = ender({
      chats: () => chats,
      stop: () => void done.push('stop'),
      kill: () => void done.push('kill'),
      exit: (code) => void done.push(`exit ${code}`),
      after: (ms, run) => void (timer = { ms, run }),
    });
    const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
    return { done, end, closed: async () => (closed(), await settle()), timer: () => timer! };
  }

  it.each([[null], [false]])('is as before where no chat is on (%s)', (on) => {
    const w = world(on);
    w.end(0, true);
    expect(w.done).toEqual(['kill', 'exit 0']);
  });

  it('ends the builds at once, closes the chats and exits when they are closed', async () => {
    const w = world(true);
    w.end(0, true);
    expect(w.done).toEqual(['stop', 'kill', 'close']);
    await w.closed();
    expect(w.done.slice(3)).toEqual(['kill', 'exit 0']);
  });

  it('exits after 5 seconds, whatever is still open', () => {
    const w = world(true);
    w.end(1, false);
    expect(w.timer().ms).toBe(5000);
    w.timer().run();
    expect(w.done.slice(3)).toEqual(['kill', 'exit 1']);
  });

  it('has begun: no build is started any more, though one was about to be', async () => {
    // A module of its own, since what has ended does not begin again.
    vi.resetModules();
    const { runChild, stopBuilds } = await import('./keeper.ts');
    const made = join(fresh(), 'made');
    const build = () => runChild(process.execPath, ['-e', `require('node:fs').writeFileSync(${JSON.stringify(made)}, '')`], { PATH }, 10_000);
    expect(await build()).toEqual({ ok: true });
    expect(existsSync(made)).toBe(true);
    rmSync(made);
    stopBuilds();
    let told = false;
    void build().then(() => (told = true));
    await sleep(1500);
    expect([existsSync(made), told]).toEqual([false, false]);
  });

  it('exits at once at a second signal, and not at a second reason of its own', () => {
    const w = world(true);
    w.end(0, true);
    w.end(1, false);
    expect(w.done).toEqual(['stop', 'kill', 'close']);
    w.end(0, true);
    expect(w.done.slice(3)).toEqual(['kill', 'exit 0']);
  });
});
