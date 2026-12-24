// `mac/keeper-job.ts`, which a job starts in every account of a Mac. Everything here is made up and lives under the
// temporary folder, HOME and the adapters folder too. No row switches a chat on.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const JOB = join(import.meta.dirname, 'keeper-job.ts');
const KEEPER = join(import.meta.dirname, 'keeper.ts');
const PATH = '/usr/bin:/bin';
const WAIT_MS = 25_000;
const UID = process.getuid!();

const base = mkdtempSync(join(tmpdir(), 'keeper-job-'));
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

/** A made-up adapter `p` in a folder of adapters; `load` runs as it is loaded, `build` first in its build. */
function adapterIn(adapters: string, o: { load?: string; build?: string; name?: string; extra?: string } = {}): void {
  mkdirSync(join(adapters, 'p'), { recursive: true });
  writeFileSync(join(adapters, 'p', 'index.ts'), [
    "import { execFileSync } from 'node:child_process';",
    o.load ?? '',
    "export const timeZone = 'UTC';",
    'export function build({ repo, now }) {',
    o.build ?? '',
    "  const commit = execFileSync('/usr/bin/git', ['rev-parse', 'refs/heads/main'], { cwd: repo, encoding: 'utf8' }).trim();",
    `  const display = { format: 1, project: { id: 'p', name: ${JSON.stringify(o.name ?? 'Made up')} }, built: { commit, at: now.toISOString() },`,
    "    vocab: { group: 'Part', groups: 'Parts', coordinator: 'Keeper', answerPlace: 'here', looseGroup: 'Other' },",
    `    groups: [], items: [], decided: [], usage: null, ${o.extra ?? ''} };`,
    '  return { display, news: { snapshot: null, lines: [] } };',
    '}',
    '',
  ].join('\n'));
}

function mac() {
  const repo = fresh();
  git(repo, 'init', '-q', '-b', 'main', '--template=');
  git(repo, 'config', 'user.name', 't');
  git(repo, 'config', 'user.email', 't@example.invalid');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'made up');
  const commit = git(repo, 'rev-parse', 'refs/heads/main');
  const spool = fresh();
  const adapters = fresh();
  adapterIn(adapters);
  const list = join(fresh(), 'machine.list');
  writeFileSync(list, [
    'format=1', 'user=someone', 'rules_page=/made-up/rules.md', 'managed_settings=/made-up/managed.json',
    `project.p.repo=${repo}`, `project.p.spool=${spool}`, '',
  ].join('\n'));
  const home = fresh();
  const env: NodeJS.ProcessEnv = {
    HOME: home, USER: 'someone', PATH, WIDEAWAKE_UID: String(UID), WIDEAWAKE_ADAPTERS: adapters, WIDEAWAKE_PROGRAM: join(base, 'no-program'),
  };
  const display = join(spool, 'spool', 'display.json');
  return { list, env, home, spool, adapters, commit, display };
}

function start(list: string, env: NodeJS.ProcessEnv, keeper = JOB) {
  const proc = spawn(process.execPath, [keeper, '--list', list], { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 90_000 });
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

/** A run that is expected to end by itself. */
const run = (args: string[], env: NodeJS.ProcessEnv) => {
  const r = spawnSync(process.execPath, [JOB, ...args], { env, encoding: 'utf8', timeout: 15_000 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
const SILENT = { status: 0, stdout: '', stderr: '' };
const refused = (line: string) => ({ status: 2, stdout: '', stderr: `${line}\n` });

describe('the account it is for', () => {
  const other = String(UID + 1);

  it('ends at once in another account: nothing is read, made or printed', () => {
    const m = mac();
    const env = { ...m.env, WIDEAWAKE_UID: other };
    expect(run(['--list', m.list], env)).toEqual(SILENT);
    // A list that would be refused, and no list asked for at all: neither is looked at.
    expect(run(['--list', join(base, 'missing.list')], env)).toEqual(SILENT);
    expect(run([], env)).toEqual(SILENT);
    expect(run(['--list', m.list], { ...env, WIDEAWAKE_ADAPTERS: 'relative', WIDEAWAKE_PROGRAM: 'relative' })).toEqual(SILENT);
    expect([readdirSync(m.spool), readdirSync(m.home)]).toEqual([[], []]);
  });

  it.each(['9999999999', ...(UID === 0 ? [] : ['0'])])('takes %s for a number of an account', (uid) => {
    expect(run(['--list', join(base, 'missing.list')], { PATH, WIDEAWAKE_UID: uid })).toEqual(SILENT);
  });

  it('must be named to the job', () => {
    const m = mac();
    const { WIDEAWAKE_UID: _, ...env } = m.env;
    expect(run(['--list', m.list], env)).toEqual(refused('keeper: WIDEAWAKE_UID must be the number of an account'));
    expect(readdirSync(m.spool)).toEqual([]);
  });

  it('is not asked by the command for a person, which reads neither setting', async () => {
    const m = mac();
    const dir = fresh();
    for (const log of ['relative', join(dir, 'log')]) {
      const k = start(m.list, { ...m.env, WIDEAWAKE_UID: other, WIDEAWAKE_LOG: log }, KEEPER);
      await until(k, () => k.out.includes('serves p'), 'the first line');
      expect(k.err).toBe('');
      k.proc.kill('SIGTERM');
      while (!ended(k.proc)) await sleep(20);
      // As before, a signal is an end of 0 there.
      expect(k.proc.exitCode).toBe(0);
    }
    expect(readdirSync(dir)).toEqual([]);
  });

  it.each(['', 'someone', '-1', '+1', '1.5', '007', '00', ' 1', '1 ', '1\n', '0x1f', '1e3', '12345678901'])('refuses %j', (uid) => {
    const m = mac();
    expect(run(['--list', m.list], { ...m.env, WIDEAWAKE_UID: uid })).toEqual(refused('keeper: WIDEAWAKE_UID must be the number of an account'));
    expect(readdirSync(m.spool)).toEqual([]);
  });

  it('runs as before in its own account', async () => {
    const m = mac();
    const k = start(m.list, { ...m.env, WIDEAWAKE_UID: String(UID) });
    await until(k, () => existsSync(m.display) && k.out.includes('built p '), 'build');
    expect(k.err).toBe('');
  });

  it('makes no log in another account', () => {
    const m = mac();
    const dir = fresh();
    for (const log of [join(dir, 'log'), 'relative']) {
      expect(run(['--list', m.list], { ...m.env, WIDEAWAKE_UID: other, WIDEAWAKE_LOG: log })).toEqual(SILENT);
    }
    expect(readdirSync(dir)).toEqual([]);
  });
});

/** The lines of a log file without their times, each of which must be there. */
function logged(file: string): string[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
    const at = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z (.*)$/.exec(line);
    expect(at).not.toBeNull();
    return at![1]!;
  });
}

describe('its own log', () => {
  const logFile = (): string => join(fresh(), 'keeper.log');

  it('holds every line of the log, and the output none', async () => {
    const m = mac();
    const log = logFile();
    const k = start(m.list, { ...m.env, WIDEAWAKE_LOG: log });
    await until(k, () => logged(log).length === 2, 'two lines');
    expect(logged(log)).toEqual(['serves p', `built p ${m.commit.slice(0, 12)}`]);
    expect([k.out, k.err, statSync(log).mode & 0o777]).toEqual(['', '', 0o600]);
  });

  it.each(['relative/log', '', './log'])('refuses %j for a log', (log) => {
    const m = mac();
    expect(run(['--list', m.list], { ...m.env, WIDEAWAKE_LOG: log })).toEqual(refused('keeper: WIDEAWAKE_LOG must be an absolute path'));
    expect(readdirSync(m.spool)).toEqual([]);
  });

  it('holds every refusal, which is on the error output too', () => {
    const m = mac();
    const log = logFile();
    const env = { ...m.env, WIDEAWAKE_LOG: log };
    const said: [string[], NodeJS.ProcessEnv, string][] = [
      [[], env, 'usage: node mac/keeper.ts --list <path>'],
      [['--list', m.list], { ...env, WIDEAWAKE_UID: 'x' }, 'keeper: WIDEAWAKE_UID must be the number of an account'],
      [['--list', m.list], { ...env, WIDEAWAKE_SPOOL: m.spool }, 'keeper: --list and WIDEAWAKE_SPOOL together'],
      [['--list', m.list], { ...env, WIDEAWAKE_ADAPTERS: 'x' }, 'keeper: WIDEAWAKE_ADAPTERS must be an absolute folder'],
      [['--list', m.list], { ...env, WIDEAWAKE_PROGRAM: 'x' }, 'keeper: WIDEAWAKE_PROGRAM must be an absolute path'],
      [['--list', join(base, 'missing.list')], env, 'machine list refused'],
    ];
    for (const [args, with_, line] of said) expect(run(args, with_)).toEqual(refused(line));
    expect(logged(log)).toEqual(said.map(([, , line]) => line));
  });

  it('builds on where no line can be written', async () => {
    const m = mac();
    const log = join(fresh(), 'not-there', 'keeper.log');
    const k = start(m.list, { ...m.env, WIDEAWAKE_LOG: log });
    await until(k, () => existsSync(m.display), 'build');
    await sleep(500);
    expect([ended(k.proc), k.out, k.err, existsSync(join(log, '..'))]).toEqual([false, '', '', false]);
    // A refusal is still told.
    expect(run([], { ...m.env, WIDEAWAKE_LOG: log })).toEqual(refused('usage: node mac/keeper.ts --list <path>'));
  });

  // An error from outside every catch, thrown in the program once it has begun to serve.
  const failing = (thrown: string, how: 'thrown' | 'rejected', log: string): string => {
    const code = `import { readFileSync } from 'node:fs';
      const timer = setInterval(() => {
        let text = '';
        try { text = readFileSync(${JSON.stringify(log)}, 'utf8'); } catch {}
        if (!text.includes('serves p')) return;
        clearInterval(timer);
        ${how === 'thrown' ? `throw ${thrown};` : `void Promise.reject(${thrown});`}
      }, 20);`;
    return `--import=data:text/javascript,${encodeURIComponent(code)}`;
  };

  it.each([
    ["new TypeError('/made-up/secret words')", 'thrown', 'ends: TypeError'],
    ["Object.assign(new Error('/made-up/secret words'), { code: 'EMADE', path: '/made-up/path' })", 'thrown', 'ends: Error EMADE'],
    ["new RangeError('/made-up/secret words')", 'rejected', 'ends: RangeError'],
    // What is no name or code of an error's may be a path or a text.
    ["Object.assign(new Error('x'), { name: '/made-up/secret', code: 'two words' })", 'thrown', 'ends: Error'],
    ["Object.assign(new Error('x'), { code: 128 })", 'thrown', 'ends: Error 128'],
    ["Object.assign(new Error('x'), { code: 1.5 })", 'thrown', 'ends: Error'],
    [`Object.assign(new Error('x'), { name: '${'N'.repeat(35)}Error', code: '${'C_9'.repeat(13)}C' })`, 'thrown', `ends: ${'N'.repeat(35)}Error ${'C_9'.repeat(13)}C`],
    [`Object.assign(new Error('x'), { name: '${'N'.repeat(36)}Error', code: '${'C'.repeat(41)}' })`, 'thrown', 'ends: Error'],
    ["Object.assign(new Error('x'), { name: 'made_up', code: 'Secret' })", 'thrown', 'ends: Error'],
    ['null', 'thrown', 'ends: Error'],
    // A name is an error's only where it ends so: any other word may be a person's.
    ["Object.assign(new Error('x'), { name: 'Maria' })", 'thrown', 'ends: Error'],
    // A code in capitals begins with a letter, and a number has at most four digits.
    ["Object.assign(new Error('x'), { code: 4915550001 })", 'thrown', 'ends: Error'],
    ["Object.assign(new Error('x'), { code: '4915550001' })", 'thrown', 'ends: Error'],
    ["Object.assign(new Error('x'), { code: '_MADE' })", 'thrown', 'ends: Error'],
    ["Object.assign(new Error('x'), { code: -2 })", 'thrown', 'ends: Error -2'],
    ["Object.assign(new Error('x'), { code: -10000 })", 'thrown', 'ends: Error'],
    ["Object.assign(new Error('x'), { code: 9999 })", 'thrown', 'ends: Error 9999'],
    ["Object.assign(new Error('x'), { code: 'ENOENT' })", 'thrown', 'ends: Error ENOENT'],
    ["Object.assign(new Error('x'), { code: 'ERR_MODULE_NOT_FOUND' })", 'thrown', 'ends: Error ERR_MODULE_NOT_FOUND'],
  ] as const)('leaves one line before it ends by %s (%s)', (thrown, how, line) => {
    const m = mac();
    const log = logFile();
    const r = run(['--list', m.list], { ...m.env, WIDEAWAKE_LOG: log, NODE_OPTIONS: failing(thrown, how, log) });
    expect(r.status).toBe(1);
    expect(logged(log).filter((l) => !l.startsWith('built '))).toEqual(['serves p', line]);
  });
});

// A job starts the program again only after an end that is not 0.
describe('ended by a signal', () => {
  const SIGNALS = [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]] as const;

  it.each(SIGNALS)('says %s and ends with %i', async (signal, code) => {
    const m = mac();
    const log = join(fresh(), 'keeper.log');
    const k = start(m.list, { ...m.env, WIDEAWAKE_LOG: log });
    await until(k, () => logged(log).length === 2, 'two lines');
    k.proc.kill(signal);
    while (!ended(k.proc)) await sleep(20);
    expect([k.proc.exitCode, k.proc.signalCode, k.err]).toEqual([code, null, '']);
    expect(logged(log)).toEqual(['serves p', `built p ${m.commit.slice(0, 12)}`, `ends: ${signal}`]);
  });

  it('says so on the output where no log is named', async () => {
    const m = mac();
    const k = start(m.list, m.env);
    await until(k, () => k.out.includes('built p '), 'build');
    k.proc.kill('SIGTERM');
    while (!ended(k.proc)) await sleep(20);
    expect([k.proc.exitCode, k.out.trimEnd().endsWith(' ends: SIGTERM')]).toEqual([143, true]);
  });

  it('does both while the rest is still being loaded', () => {
    const m = mac();
    const log = join(fresh(), 'keeper.log');
    // A signal of the system's is heard only when the loop next looks, which no row can time: the job's listener is called instead,
    // as the job begins to listen for the last of the three.
    const code = `const on = process.on;
      process.on = function (name, ...rest) {
        const done = on.call(this, name, ...rest);
        if (name === 'SIGHUP') { process.on = on; process.emit('SIGTERM', 'SIGTERM'); }
        return done;
      };`;
    const r = run(['--list', m.list], { ...m.env, WIDEAWAKE_LOG: log, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(code)}` });
    expect([r, logged(log), readdirSync(m.spool)]).toEqual([{ status: 143, stdout: '', stderr: '' }, ['ends: SIGTERM'], []]);
  });
});

// The build's words may be a path or a person's, and a log that is kept holds none of them.
describe('a failed build in a kept log', () => {
  async function reasonOf(script: string): Promise<string> {
    vi.resetModules();
    const { keepLog, runChild } = await import('./keep.ts');
    keepLog(() => {});
    const r = await runChild(process.execPath, ['-e', script], { HOME: fresh(), PATH }, 10_000);
    return r.ok ? 'ok' : r.reason;
  }
  const thrown = (error: string): string => `throw ${error}`;
  const printed = (err: string, out = ''): string => `process.stdout.write(${JSON.stringify(out)}); process.stderr.write(${JSON.stringify(err)}); process.exitCode = 1`;

  it.each([
    ['an error', thrown("new Error('no records in /made-up/Maria Example')"), 'Error'],
    ['its kind', thrown("new TypeError('call her on Monday')"), 'TypeError'],
    ['a code', thrown("Object.assign(new Error('made up'), { code: 'EMADE', path: '/made-up/path' })"), 'Error EMADE'],
    ['a code that is a number', thrown("Object.assign(new Error('made up'), { code: 128 })"), 'Error 128'],
    ['a code of Node\'s own', "require('/made-up/not-there')", 'Error MODULE_NOT_FOUND'],
    ['words for a code', thrown("Object.assign(new Error('made up'), { code: 'Maria Example' })"), 'Error'],
    ['a code written in the message', thrown("new Error('x\\n  code: \\'MARIA\\'')"), 'Error'],
    ['no name', thrown("Object.assign(new Error('Maria'), { name: 'Trouble' })"), 'ended with 1'],
    ['a name too long', printed(`${'N'.repeat(36)}Error: x\n`), 'ended with 1'],
    ['what build caught', printed("could not read the project's records: RangeError\n"), 'RangeError'],
    ['what build caught, with words', printed("could not read the project's records: Maria Example\n"), 'ended with 1'],
    ['what build caught, a word that is no error\'s name', printed("could not read the project's records: Maria\n"), 'Error'],
    ['what build caught, a name too long', printed(`could not read the project's records: ${'N'.repeat(36)}Error\n`), 'Error'],
    ['a code of ten digits', thrown("Object.assign(new Error('made up'), { code: 4915550001 })"), 'Error'],
    ['a code of ten digits in a text', thrown("Object.assign(new Error('made up'), { code: '4915550001' })"), 'Error'],
    ['ten digits beside the name', printed('Error [4915550001]: made up\n'), 'Error'],
    ['a number below nothing', thrown("Object.assign(new Error('made up'), { code: -2 })"), 'Error -2'],
    ['a code of the system\'s', thrown("Object.assign(new Error('made up'), { code: 'ENOENT' })"), 'Error ENOENT'],
    ['a code beside the name', printed('Error [ERR_MODULE_NOT_FOUND]: made up\n'), 'Error ERR_MODULE_NOT_FOUND'],
    ['the number of a refused display', printed('display refused (422): items[0].MariaExample: unexpected key\n'), 'display refused (422)'],
    ['that number beside a warning', printed("git: error: couldn't create '/made-up/path'\ndisplay refused (413): Maria Example has too many\n"), 'display refused (413)'],
    ['a number of four digits', printed('display refused (4220): Maria Example\n'), 'ended with 1'],
    ['a line of its own', printed('display refused: items[0].MariaExample\n'), 'ended with 1'],
    ['a path', printed('/made-up/Maria Example\n'), 'ended with 1'],
    ['a refused display', printed('', 'refused: items[0].fields[1].text phone\nrefused: project.name email\n'), 'refused: items[0].fields[1].text phone'],
    ['other words on the output', printed('', 'refused: call Maria email\n'), 'ended with 1'],
    ['a refused display beside a warning', printed("git: error: couldn't create '/made-up/path'\n", 'refused: project.name phone\n'), 'refused: project.name phone'],
    ['nothing', 'process.exitCode = 3', 'ended with 3'],
    ['a signal', "process.kill(process.pid, 'SIGKILL')", 'ended by SIGKILL'],
    ['no fault', '', 'ok'],
  ])('is told by %s alone', async (_what, script, reason) => {
    expect(await reasonOf(script)).toBe(reason);
  });

  it.each([
    ['as its adapter is loaded', { load: "throw new Error('no records in /made-up/Maria Example: call her');" }, 'Error'],
    ['inside its build', { build: "throw new RangeError('Maria Example');" }, 'RangeError'],
    ['inside its build with an error named by a person', { build: "throw Object.assign(new Error('x'), { name: 'Maria' });" }, 'Error'],
    ['at a display that is refused', { name: `Maria ${'0'.repeat(10)}` }, 'refused: project.name phone'],
    ['at a display of the wrong shape', { extra: 'MariaExample: 1' }, 'display refused (422)'],
  ])('holds no words of one that fails %s', async (_what, o, reason) => {
    const m = mac();
    adapterIn(m.adapters, o);
    const log = join(fresh(), 'keeper.log');
    const k = start(m.list, { ...m.env, WIDEAWAKE_LOG: log });
    await until(k, () => logged(log).length === 2, 'two lines');
    expect(logged(log)).toEqual(['serves p', `not built p: ${reason}`]);
  });
});

const ROOT = join(import.meta.dirname, '..');
/**
 * The folders an installer copies, and the two files it takes from outside them by their whole names: one is read as
 * the chat's part is loaded, the other is imported by the display's format.
 */
const FOLDERS = ['mac', 'format', 'machine', 'adapters'];
const TEMPLATE = 'core/templates/claude/settings-deny.json';
const PROOF = 'heavy/proof.js';

/** What a text imports by name: statically, as it runs, as a type, or asked of `import.meta.resolve`. */
const imported = (text: string): string[] =>
  [...text.matchAll(/(?:\bfrom|\bimport\.meta\.resolve\s*\(|\bimport\b(?:\s*\()?)\s*(?:\/\*[\s\S]*?\*\/\s*)?['"]([^'"\s]+)['"]/g)].map((m) => m[1]!);

/** The job's entry, the command each build runs, and every adapter there is, which the registry loads by a made name. */
const entries = (): string[] => [
  'mac/keeper-job.ts',
  'mac/wideawake.ts',
  ...readdirSync(join(ROOT, 'adapters')).map((id) => `adapters/${id}/index.ts`).filter((file) => existsSync(join(ROOT, file))),
];

/** Every file of this repository that the imports lead to from the entries, and every import that is not relative. */
function walk(): { files: string[]; others: string[] } {
  const files = new Set(entries());
  const others = new Set<string>();
  // A Set gives what is added to it while it is walked.
  for (const file of files) {
    for (const to of imported(readFileSync(join(ROOT, file), 'utf8'))) {
      if (to.startsWith('.')) files.add(join(file, '..', to));
      else others.add(to);
    }
  }
  return { files: [...files].sort(), others: [...others].sort() };
}

describe('all the program loads', () => {
  it('is read in every form an import takes by name', () => {
    const forms = [
      "import './a.ts';",
      "import { b } from './b.ts';",
      "export * from './c.ts';",
      "await import('./d.ts');",
      "await import(/* why */ './e.ts');",
      "type F = import('./f.ts').F;",
      "import.meta.resolve('./g.ts');",
      "import.meta.resolve(/* why */ './h.ts');",
    ];
    expect(imported(forms.join('\n'))).toEqual(['./a.ts', './b.ts', './c.ts', './d.ts', './e.ts', './f.ts', './g.ts', './h.ts']);
  });

  it('lies in four folders and two files', () => {
    const { files, others } = walk();
    expect(files).toContain('mac/live/wall.ts');
    expect(files).toContain('mac/keeper.ts');
    // A copy that holds no project's adapter has none to walk.
    const adapters = readdirSync(join(ROOT, 'adapters')).filter((id) => existsSync(join(ROOT, 'adapters', id, 'index.ts')));
    expect(files.filter((f) => f.startsWith('adapters/')).length > 0).toBe(adapters.length > 0);
    expect(files.filter((f) => !FOLDERS.includes(f.split('/')[0]!))).toEqual([PROOF]);
    expect(others.filter((o) => !o.startsWith('node:'))).toEqual([]);
    const source = (file: string): string => readFileSync(join(ROOT, file), 'utf8');
    // An import whose name is made as the program runs cannot be walked: the registry's, of an adapter, is the only one.
    expect(files.filter((f) => /\bimport\(\s*(?:\/\*.*?\*\/\s*)?[^'"\s/]/.test(source(f)))).toEqual(['mac/registry.ts']);

    // What is named from where a file itself is: `new URL` beside `import.meta.url`, `join` on `import.meta.dirname`.
    const outside: string[] = [];
    const unread: string[] = [];
    for (const file of files) {
      // Without the lines that are comments, which read nothing.
      const text = source(file).replace(/^\s*\/\/.*$/gm, '');
      const named = [
        ...[...text.matchAll(/new URL\(\s*'([^'\n]*)'[^\n]*?import\.meta\.url\)/g)].map((m) => [m[1]!]),
        ...[...text.matchAll(/join\(import\.meta\.dirname((?:,\s*'[^'\n]*')+)\)/g)].map((m) => [...m[1]!.matchAll(/'([^']*)'/g)].map((p) => p[1]!)),
      ];
      for (const parts of named) {
        const to = join(file, '..', ...parts);
        // `.` is the repository itself, which is no file that is read.
        if (to !== '.' && !FOLDERS.includes(to.split('/')[0]!)) outside.push(`${file}: ${to}`);
      }
      const rest = (text.match(/import\.meta\.(?:url|dirname|filename)/g)?.length ?? 0) - named.length;
      if (rest > 0) unread.push(file);
    }
    // The second is read by `keep` alone, which is the installed command's: this program imports the file, not that.
    expect(outside).toEqual(['mac/keep.ts: package.json', `mac/live/reading.ts: ${TEMPLATE}`]);
    for (const file of ['mac/keeper-job.ts', 'mac/keeper.ts', 'mac/wideawake.ts']) expect(source(file)).not.toMatch(/\{[^}]*\bkeep\b[^}]*\}\s*(?:from\b|=)/);
    // Named in no form read above: it takes the files beside it, which are in `mac`.
    expect(unread).toEqual(['mac/selftest.ts']);
  });

  /** What an installer copies: the folders without their tests, and the two files, less the one left out. */
  function installed(without?: string): string {
    const tree = fresh();
    for (const part of ['mac', 'format', 'machine']) cpSync(join(ROOT, part), join(tree, part), { recursive: true, filter: (from) => !/\.test\.\w+$/.test(from) });
    for (const file of [TEMPLATE, PROOF]) {
      if (file === without) continue;
      mkdirSync(join(tree, file, '..'), { recursive: true });
      cpSync(join(ROOT, file), join(tree, file));
    }
    return tree;
  }
  /** Only these reach the program from the job that starts it. */
  const jobEnv = (m: ReturnType<typeof mac>, log: string): NodeJS.ProcessEnv => ({
    HOME: m.home, USER: 'someone', PATH, WIDEAWAKE_UID: String(UID), WIDEAWAKE_LOG: log,
    WIDEAWAKE_PROGRAM: join(base, 'no-program'), WIDEAWAKE_ADAPTERS: m.adapters,
  });
  const entries = (folder: string): string[] => readdirSync(folder, { recursive: true, encoding: 'utf8' }).sort();
  /** Folders too, so that nothing could be made in one; `write` gives it back, for the folder to be removed. */
  function modes(folder: string, write: boolean): void {
    for (const path of ['.', ...entries(folder)].map((p) => join(folder, p))) {
      const dir = statSync(path).isDirectory();
      chmodSync(path, (dir ? 0o555 : 0o444) | (write ? 0o200 : 0));
    }
  }
  const state = (folder: string): string[] => entries(folder).map((p) => `${p} ${statSync(join(folder, p)).mtimeMs} ${statSync(join(folder, p)).size}`);

  async function runInstalled(without: string | undefined, done: (lines: string[]) => boolean) {
    const m = mac();
    const tree = installed(without);
    const log = join(fresh(), 'keeper.log');
    modes(tree, false);
    modes(m.adapters, false);
    try {
      const before = state(tree);
      const k = start(m.list, jobEnv(m, log), join(tree, 'mac', 'keeper-job.ts'));
      await until(k, () => existsSync(m.display) && done(logged(log)), 'build and lines');
      // The chat's part is loaded beside the first build.
      await sleep(3000);
      expect([ended(k.proc), k.out, k.err]).toEqual([false, '', '']);
      expect(state(tree)).toEqual(before);
      return { lines: logged(log), built: `built p ${m.commit.slice(0, 12)}` };
    } finally {
      modes(tree, true);
      modes(m.adapters, true);
    }
  }

  it('runs from a read-only copy of those, builds and loads the chat\'s part', async () => {
    const r = await runInstalled(undefined, (lines) => lines.length >= 2);
    expect(r.lines).toEqual(['serves p', r.built]);
  });

  // That the chat's part was loaded above shows in no line; without the file it says that it was not.
  it('cannot load the chat\'s part from a copy without the settings file', async () => {
    const r = await runInstalled(TEMPLATE, (lines) => lines.length >= 3);
    expect([...r.lines].sort()).toEqual([r.built, 'serves p', 'the chat\'s part cannot be loaded'].sort());
  });

  it('ends with an error and serves nothing from a copy without the proof\'s file', async () => {
    const m = mac();
    const log = join(fresh(), 'keeper.log');
    const k = start(m.list, jobEnv(m, log), join(installed(PROOF), 'mac', 'keeper-job.ts'));
    const end = Date.now() + WAIT_MS;
    while (!ended(k.proc) && Date.now() < end) await sleep(50);
    expect([k.proc.exitCode, k.out, logged(log)]).toEqual([1, '', ['ends: Error ERR_MODULE_NOT_FOUND']]);
    expect(existsSync(m.display)).toBe(false);
  });

  // The same copy, which cannot be loaded: an end of 0 says that nothing of it was.
  it('looks at the account before it loads anything', () => {
    const m = mac();
    const dir = fresh();
    const env = { ...jobEnv(m, join(dir, 'keeper.log')), WIDEAWAKE_UID: String(UID + 1) };
    const r = spawnSync(process.execPath, [join(installed(PROOF), 'mac', 'keeper-job.ts'), '--list', m.list], { env, encoding: 'utf8', timeout: 15_000 });
    expect([r.status, r.stdout, r.stderr]).toEqual([0, '', '']);
    expect([readdirSync(dir), readdirSync(m.spool), readdirSync(m.home)]).toEqual([[], [], []]);
  });

  // A stand-in in a copy, in the chat's place: one that is on and whose close never ends. No chat is switched on.
  it('says one signal and keeps its number where a second ends a close that hangs', async () => {
    const m = mac();
    const tree = installed();
    writeFileSync(join(tree, 'mac', 'live', 'chats.ts'), [
      'export function chats({ log }) {',
      "  log('a made-up chat is on');",
      '  return { on: () => true, close: () => new Promise(() => {}) };',
      '}',
      '',
    ].join('\n'));
    const log = join(fresh(), 'keeper.log');
    const k = start(m.list, jobEnv(m, log), join(tree, 'mac', 'keeper-job.ts'));
    await until(k, () => logged(log).includes('a made-up chat is on') && existsSync(m.display), 'chat and build');
    k.proc.kill('SIGTERM');
    await until(k, () => logged(log).includes('ends: SIGTERM'), 'the line of the first signal');
    const from = performance.now();
    k.proc.kill('SIGINT');
    while (!ended(k.proc)) await sleep(20);
    // Sooner than the 5 seconds the close is given.
    expect(performance.now() - from).toBeLessThan(4000);
    expect(k.proc.exitCode).toBe(143);
    expect(logged(log).filter((l) => l.startsWith('ends: '))).toEqual(['ends: SIGTERM']);
  });
});
