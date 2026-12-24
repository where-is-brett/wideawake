// `wideawake keeper` as a dashboard has it: the package, made and installed in a made-up project. HOME and every folder
// are under the temporary folder, so no real project, data folder or adapter of this Mac is ever read.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { packFrom } from '../scripts/package.ts';

const ROOT = join(import.meta.dirname, '..');
const PATH = process.env['PATH'] ?? '';
const WAIT_MS = 40_000;
const LOOKS_MS = 11_000; // a little over one look

const base = realpathSync(mkdtempSync(join(tmpdir(), 'keeper-package-')));
let n = 0;
const fresh = (): string => {
  const d = join(base, `d-${n++}`);
  mkdirSync(d);
  return d;
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// A made-up adapter. A build notes its process in `building`, and stays in it for as long as `slow` is there.
// `repo` is the expression for defaultRepo, or false for none; `first` are statements run at the loading.
function adapter(project: string, id: string, o: { repo?: string | false; first?: string } = {}): void {
  mkdirSync(join(project, 'adapters', id), { recursive: true });
  writeFileSync(join(project, 'adapters', id, 'index.ts'), [
    "import { execFileSync } from 'node:child_process';",
    "import { existsSync, writeFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    "export const timeZone = 'UTC';",
    o.repo === false ? '' : `export const defaultRepo = ${o.repo ?? "join(import.meta.dirname, '..', '..')"};`,
    o.first ?? '',
    'export const heavy = async () => {',
    `  if (existsSync(${JSON.stringify(join(base, 'slow'))})) {`,
    `    writeFileSync(${JSON.stringify(join(base, 'building'))}, String(process.pid));`,
    '    await new Promise((done) => setTimeout(done, 60_000));',
    '  }',
    '  return { entries: [], leaveOut: new Set() };',
    '};',
    'export function build({ repo, now }) {',
    "  const commit = execFileSync('git', ['-C', repo, 'rev-parse', 'refs/heads/main'], { encoding: 'utf8' }).trim();",
    '  return { display: {',
    '    format: 2,',
    `    project: { id: ${JSON.stringify(id)}, name: 'Made up' },`,
    '    built: { commit, at: now.toISOString() },',
    "    vocab: { group: 'area', groups: 'areas', coordinator: 'the manager', answerPlace: 'here', looseGroup: 'Elsewhere' },",
    '    groups: [], items: [], decided: [], usage: null,',
    '  } };',
    '}',
    '',
  ].join('\n'));
}

function folder(...names: string[]): string {
  const dir = fresh();
  writeFileSync(join(dir, 'package.json'), '{ "name": "shop", "private": true, "type": "module" }\n');
  for (const name of names) adapter(dir, name);
  return dir;
}

function git(repo: string, ...args: string[]): string {
  const r = spawnSync('git', ['-C', repo, ...args], { env: { PATH, HOME: base }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

const commit = (repo: string): string => {
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'made up');
  return git(repo, 'rev-parse', 'refs/heads/main');
};

function repository(dir: string): void {
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 't');
  git(dir, 'config', 'user.email', 't@example.invalid');
  git(dir, 'add', '--', 'package.json', 'adapters');
  commit(dir);
}

let installed = ''; // the package as npm puts it into a project
let shop = ''; // a dashboard's folder

beforeAll(() => {
  const out = fresh();
  const { file } = packFrom(ROOT, out);
  shop = folder('shop');
  repository(shop);
  const home = fresh();
  const r = spawnSync('npm', ['install', '--offline', '--ignore-scripts', file], {
    cwd: shop, encoding: 'utf8', timeout: 120_000,
    env: {
      PATH, HOME: home, npm_config_cache: join(home, 'cache'), npm_config_userconfig: join(home, 'no-npmrc'),
      npm_config_globalconfig: join(home, 'no-global-npmrc'), npm_config_offline: 'true', npm_config_audit: 'false',
      npm_config_fund: 'false', npm_config_update_notifier: 'false',
    },
  });
  if (r.status !== 0) throw new Error(`${r.stdout}${r.stderr}`);
  installed = join(shop, 'node_modules', 'wideawake');
}, 180_000);

// Every keeper a case starts, and every build it waits in, so that a failed case leaves none running.
const keepers: ChildProcess[] = [];
const builds: number[] = [];

const ended = (p: ChildProcess): boolean => p.exitCode !== null || p.signalCode !== null;
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  for (const p of keepers.splice(0)) {
    if (ended(p)) continue;
    p.kill('SIGTERM');
    for (let i = 0; i < 40 && !ended(p); i++) await sleep(50);
    p.kill('SIGKILL');
  }
  for (const pid of builds.splice(0)) if (alive(pid)) process.kill(pid, 'SIGKILL');
  for (const name of ['slow', 'building']) rmSync(join(base, name), { force: true });
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

interface Start { node?: string[]; cwd?: string; before?: string[]; args?: string[]; home?: string; env?: Record<string, string>; pkg?: string }
const commandOf = (o: Start): string[] => [join(o.pkg ?? installed, 'package', 'bin.js'), ...(o.before ?? []), 'keeper', ...(o.args ?? [])];
const envOf = (home: string, o: Start): NodeJS.ProcessEnv => ({ PATH: '/usr/bin:/bin', HOME: home, USER: 'someone', ...o.env });

function start(o: Start = {}) {
  const home = o.home ?? fresh();
  const proc = spawn(process.execPath, [...(o.node ?? []), ...commandOf(o)], { cwd: o.cwd ?? shop, env: envOf(home, o), stdio: ['ignore', 'pipe', 'pipe'], timeout: 150_000 });
  keepers.push(proc);
  const k = { proc, home, out: '', err: '' };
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

async function exit(k: Keeper): Promise<number | null> {
  const end = Date.now() + WAIT_MS;
  while (!ended(k.proc)) {
    if (Date.now() > end) throw new Error(`the keeper did not end\n${k.out}${k.err}`);
    await sleep(50);
  }
  await sleep(100); // for the last of its output
  return k.proc.exitCode;
}

const lines = (k: Keeper): string[] => k.out.split('\n').filter((l) => l !== '').map((l) => l.slice(l.indexOf(' ') + 1));
const data = (home: string): string => join(home, 'wideawake', 'shop', 'spool');
const builtFrom = (dir: string): string | undefined => {
  try {
    return (JSON.parse(readFileSync(join(dir, 'display.json'), 'utf8')) as { built: { commit: string } }).built.commit;
  } catch {
    return undefined;
  }
};
const filesIn = (dir: string): string[] => (readdirSync(dir, { recursive: true }) as string[]).sort();
const head = (): string => git(shop, 'rev-parse', 'refs/heads/main');

// A keeper whose build is under way and stays so. Gives the build's process.
async function building(o: Start = {}): Promise<{ k: Keeper; pid: number }> {
  writeFileSync(join(base, 'slow'), '');
  const k = start(o);
  await until(k, () => existsSync(join(base, 'building')) && readFileSync(join(base, 'building'), 'utf8') !== '', 'build under way');
  const pid = Number(readFileSync(join(base, 'building'), 'utf8'));
  builds.push(pid);
  return { k, pid };
}

it("builds at the start and after a commit on main, and marks the data folder for the project's folder", async () => {
  const first = head();
  const k = start();
  await until(k, () => lines(k).length === 2, 'first build');
  expect(builtFrom(data(k.home))).toBe(first);
  expect(JSON.parse(readFileSync(join(data(k.home), 'project-folder.json'), 'utf8'))).toEqual({ folder: shop });
  const second = commit(shop);
  await until(k, () => lines(k).length === 3, 'second build');
  expect(builtFrom(data(k.home))).toBe(second);
  expect(lines(k)).toEqual(['serves shop', `built shop ${first.slice(0, 12)}`, `built shop ${second.slice(0, 12)}`]);
  expect(k.err).toBe('');
  k.proc.kill('SIGTERM');
  expect(await exit(k)).toBe(0);
});

it('takes WIDEAWAKE_SPOOL and hands it to the build, and the usual data folder stays as it was', async () => {
  const spool = fresh();
  const k = start({ env: { WIDEAWAKE_SPOOL: spool } });
  await until(k, () => builtFrom(spool) !== undefined, 'build');
  expect(filesIn(k.home)).toEqual([]);
});

it('with two adapters, serves the one --project names', async () => {
  const dir = folder('alpha', 'beta');
  repository(dir);
  const k = start({ cwd: dir, args: ['--project', 'beta'] });
  await until(k, () => lines(k).length === 2, 'build');
  expect(lines(k)[0]).toBe('serves beta');
  expect(readdirSync(join(k.home, 'wideawake'))).toEqual(['beta']);
});

describe('refuses in one line, before anything is built', () => {
  function refused(line: string | RegExp, o: Start & { cwd: string }): void {
    const home = o.home ?? fresh();
    const before = filesIn(home);
    const r = spawnSync(process.execPath, commandOf(o), { cwd: o.cwd, env: envOf(home, o), encoding: 'utf8', timeout: 20_000 });
    expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 2, stdout: '' });
    if (typeof line === 'string') expect(r.stderr).toBe(`${line}\n`);
    else expect(r.stderr).toMatch(line);
    // No mark and no display; the data folder may not even be there.
    expect(filesIn(home)).toEqual(before);
  }
  const NO_ADAPTER = "wideawake: no adapters/<name>/index.ts in this folder; run it in your dashboard's folder";
  const USAGE = 'usage: wideawake keeper [--project <name>]';

  it('a folder with no adapter, and / leaves nothing', () => {
    refused(NO_ADAPTER, { cwd: fresh() });
    refused(NO_ADAPTER, { cwd: '/' });
  });

  it('several adapters and none named', () => {
    refused('wideawake: more than one adapter here (alpha, beta); name one with --project <name>', { cwd: folder('alpha', 'beta') });
  });

  it('a project that is not there, and words it does not take', () => {
    refused('unknown project: gamma', { cwd: shop, args: ['--project', 'gamma'] });
    for (const args of [['--project'], ['extra'], ['--project', 'shop', 'extra'], ['--list', '/made-up']]) refused(USAGE, { cwd: shop, args });
    refused(USAGE, { cwd: shop, before: ['--list', '/made-up', '--project', 'shop'] });
  });

  it('an adapter without defaultRepo', () => {
    const dir = folder();
    adapter(dir, 'shop', { repo: false });
    refused('keeper: the adapter gives no defaultRepo', { cwd: dir });
  });

  it("the records adapter's repository, as it was given or not", () => {
    const line = 'keeper: defaultRepo must be the full path of the top folder of a git repository, not of a worktree or of a folder inside one';
    for (const [given, says] of [['', 'keeper: the adapter gives no defaultRepo'], [", defaultRepo: '/made-up/records'", line]] as const) {
      const dir = folder();
      mkdirSync(join(dir, 'adapters', 'shop'), { recursive: true });
      writeFileSync(join(dir, 'adapters', 'shop', 'index.ts'), [
        `import { recordsAdapter } from ${JSON.stringify(pathToFileURL(join(installed, 'package', 'records.js')).href)};`,
        `export const { timeZone, build, answers, defaultRepo } = recordsAdapter({ id: 'shop', timeZone: 'UTC'${given} });`,
        '',
      ].join('\n'));
      refused(says, { cwd: dir });
    }
  });

  it('a defaultRepo that is not the full path of the top folder of a git repository', () => {
    const line = 'keeper: defaultRepo must be the full path of the top folder of a git repository, not of a worktree or of a folder inside one';
    const withRepo = (repo: string): string => {
      const dir = folder();
      adapter(dir, 'shop', { repo });
      mkdirSync(join(dir, 'sub'));
      return dir;
    };
    for (const repo of ["join(import.meta.dirname, '..', '..', 'sub')", "'.'"]) {
      const dir = withRepo(repo);
      repository(dir);
      refused(line, { cwd: dir });
    }
    // .git as a file, as a submodule has it.
    const apart = withRepo("join(import.meta.dirname, '..', '..')");
    git(apart, 'init', '-q', '-b', 'main', '--separate-git-dir', join(fresh(), 'kept.git'));
    refused(line, { cwd: apart });
  });

  it('an adapter that cannot be loaded, without what it says', () => {
    const dir = folder();
    adapter(dir, 'shop', { first: "throw new Error('A made-up line of the records. '.repeat(40));" });
    refused(`wideawake: cannot load ${join(dir, 'adapters', 'shop', 'index.ts')}: Error`, { cwd: dir });
  });

  it('WIDEAWAKE_ADAPTERS', () => {
    const line = "keeper: WIDEAWAKE_ADAPTERS is set; it serves the adapters of the folder it is started in";
    refused(line, { cwd: shop, env: { WIDEAWAKE_ADAPTERS: join(shop, 'adapters') } });
    refused(line, { cwd: fresh(), env: { WIDEAWAKE_ADAPTERS: join(shop, 'adapters') } });
  });

  it('a git worktree', () => {
    const tree = join(fresh(), 'tree');
    git(shop, 'worktree', 'add', '-q', '-b', `piece/made-up-${n}`, tree);
    refused("keeper: this is a git worktree, which would show a branch's page as the live one; start it in the main checkout", { cwd: tree });
  });

  it('a data folder that is marked for another project', () => {
    const home = fresh();
    mkdirSync(data(home), { recursive: true });
    writeFileSync(join(data(home), 'project-folder.json'), '{"folder":"/made-up/other"}\n');
    refused(/^wideawake: the data folder [^\n]* belongs to the project in \/made-up\/other; [^\n]*\n$/, { cwd: shop, home });
  });
});

it('keeps its lock file to its owner', async () => {
  const k = start();
  await until(k, () => lines(k).length === 2, 'first build');
  expect(statSync(join(data(k.home), 'keeper.lock')).mode & 0o777).toBe(0o600);
});

it('does not follow a link in the place of its lock file', async () => {
  const home = fresh();
  mkdirSync(data(home), { recursive: true });
  const elsewhere = join(fresh(), 'elsewhere');
  symlinkSync(elsewhere, join(data(home), 'keeper.lock'));
  const k = start({ home });
  expect(await exit(k)).toBe(2);
  expect({ out: k.out, err: k.err }).toEqual({ out: '', err: `keeper: cannot lock ${join(data(home), 'keeper.lock')}: ELOOP\n` });
  expect(existsSync(elsewhere)).toBe(false);
});

it("ends when the project's folder is gone", async () => {
  const dir = folder('shop');
  repository(dir);
  const k = start({ cwd: dir });
  await until(k, () => lines(k).length === 2, 'first build');
  renameSync(dir, `${dir}-moved`);
  expect(await exit(k)).toBe(1);
  expect(lines(k).at(-1)).toBe('ends: its folder is gone');
});

// The hour and the clock as the program has them: a small file, loaded into the keeper and not into its builds, moves
// Date.now on once there is a flag. The clock that a Mac's sleep may stop does not move with it.
describe('the hour of the installed keeper', () => {
  const builtAt = (home: string): string => (JSON.parse(readFileSync(join(data(home), 'display.json'), 'utf8')) as { built: { at: string } }).built.at;

  async function jumped(ms: number): Promise<{ k: Keeper; before: string }> {
    const dir = fresh();
    const flag = join(dir, 'jump');
    const moved = join(dir, 'clock.mjs');
    writeFileSync(moved, [
      "import { existsSync } from 'node:fs';",
      'const real = Date.now.bind(Date);',
      `Date.now = () => real() + (existsSync(${JSON.stringify(flag)}) ? ${ms} : 0);`,
      '',
    ].join('\n'));
    const k = start({ node: [`--import=${moved}`] });
    await until(k, () => lines(k).length === 2, 'first build');
    const before = builtAt(k.home);
    await sleep(2000);
    writeFileSync(flag, '');
    return { k, before };
  }

  it('builds again at the next look when the clock has moved on by three hours', async () => {
    const { k, before } = await jumped(3 * 3_600_000);
    await until(k, () => builtAt(k.home) !== before, 'second build');
    expect(lines(k)).toHaveLength(2);
  }, 120_000);

  it('does not build when it has moved on by less than 59 minutes', async () => {
    const { k, before } = await jumped(58 * 60_000);
    await sleep(2 * LOOKS_MS);
    expect(builtAt(k.home)).toBe(before);
    expect(ended(k.proc)).toBe(false);
  }, 120_000);
});

it('a second keeper for the data folder is refused, the first goes on, and after a SIGKILL a new one starts', async () => {
  const first = start();
  await until(first, () => lines(first).length === 2, 'first build');
  const second = start({ home: first.home });
  expect(await exit(second)).toBe(2);
  expect({ out: second.out, err: second.err }).toEqual({ out: '', err: 'keeper: another keeper has this data folder\n' });
  const next = commit(shop);
  await until(first, () => builtFrom(data(first.home)) === next, 'build by the first');
  first.proc.kill('SIGKILL');
  await exit(first);
  const builtAt = (): string => (JSON.parse(readFileSync(join(data(first.home), 'display.json'), 'utf8')) as { built: { at: string } }).built.at;
  const before = builtAt();
  const third = start({ home: first.home });
  // It builds at the start though the display is from main already, and says nothing of it.
  await until(third, () => builtAt() !== before, 'build at the start');
  await sleep(500);
  expect(lines(third)).toEqual(['serves shop']);
  expect(ended(third.proc)).toBe(false);
});

it('a build that outlives a killed keeper does not hold the lock', async () => {
  const { k, pid } = await building();
  k.proc.kill('SIGKILL');
  await exit(k);
  expect(alive(pid)).toBe(true);
  rmSync(join(base, 'slow'));
  const next = start({ home: k.home });
  await until(next, () => lines(next).length === 2, 'build by the next');
  expect(alive(pid)).toBe(true);
});

it('leaves no child when it ends', async () => {
  const { k, pid } = await building();
  k.proc.kill('SIGTERM');
  expect(await exit(k)).toBe(0);
  for (let i = 0; i < 40 && alive(pid); i++) await sleep(50);
  expect(alive(pid)).toBe(false);
});

it('ends when the installed package has another version, and not while the file is missing or cannot be read', async () => {
  // A copy of its own: the other rows go on with the one that is installed.
  const pkg = join(fresh(), 'wideawake');
  cpSync(installed, pkg, { recursive: true });
  const file = join(pkg, 'package.json');
  const written = readFileSync(file, 'utf8');
  const k = start({ pkg });
  await until(k, () => lines(k).length === 2, 'first build');
  for (const change of [() => rmSync(file), () => writeFileSync(file, '{ "vers'), () => writeFileSync(file, '{}'), () => writeFileSync(file, `${written}\n`)]) {
    change();
    await sleep(LOOKS_MS);
    expect(ended(k.proc)).toBe(false);
  }
  writeFileSync(file, JSON.stringify({ ...(JSON.parse(written) as object), version: '9.9.9' }));
  expect(await exit(k)).toBe(1);
  expect(lines(k).at(-1)).toBe('ends: the package is now 9.9.9');
}, 150_000);
