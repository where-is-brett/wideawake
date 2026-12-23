import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PARTS, partFiles } from './check-parts.ts';

const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const TEST_NAME = /\.(test|spec)\.[cm]?[jt]sx?$/;

// Tracked files with a test's name that no part runs, each with why. They need not be there.
const NOT_RUN: Record<string, string> = {
  // The tea stand demo copies it to test/ in the made-up project it builds, beside the site/prices.json it
  // reads. Where it lies here, that path does not exist, so it cannot run.
  'examples/tea-stand/files/prices.test.mjs': 'a file of the demo project, not a test of this one',
};

// The files with a test's name that are not in exactly one part, each with the parts that have it.
function notInOnePart(paths: string[], parts: Record<string, string[]>): Array<[string, string[]]> {
  return paths
    .filter((f) => TEST_NAME.test(f) && !(f in NOT_RUN))
    .map((f): [string, string[]] => [f, Object.keys(parts).filter((p) => parts[p].includes(f))])
    .filter(([, has]) => has.length !== 1);
}

const tracked = (...patterns: string[]) => execFileSync('git', ['ls-files', '-z', '--', ...patterns], { cwd: root, encoding: 'utf8' }).split('\0').filter((f) => f !== '');

// Asks Vitest itself which files it would run, without running any.
function vitestFiles(part: string | undefined): string[] {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
  delete env.CHECK_REPORTS;
  delete env.CHECK_VITEST_PART;
  delete env.FORCE_COLOR;
  if (part !== undefined) env.CHECK_VITEST_PART = part;
  const out = execFileSync('npx', ['vitest', 'list', '--filesOnly'], { cwd: root, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  return out.split('\n').filter((l) => l !== '').map((l) => l.replace(/^\[[^\]]*\] /, ''));
}

const partLists = (): Record<string, string[]> => ({
  courier: vitestFiles('courier'),
  rest: vitestFiles('rest'),
  guard: vitestFiles('guard'),
  'core-a': partFiles(root, 'core-a'),
  'core-b': partFiles(root, 'core-b'),
  'core-sha256': partFiles(root, 'core-sha256'),
  'core-sha256-upgrade': partFiles(root, 'core-sha256-upgrade'),
});

describe('the parts', () => {
  it('are these seven, each with one runner', () => {
    expect(PARTS.map((p) => [p.name, p.runner])).toEqual([
      ['courier', 'vitest'], ['rest', 'vitest'], ['guard', 'vitest'], ['core-a', 'node'], ['core-b', 'node'], ['core-sha256', 'node'],
      ['core-sha256-upgrade', 'node'],
    ]);
  });

  it('hold every tracked test file in exactly one of them', () => {
    const files = partLists();
    expect(Object.keys(files)).toEqual(PARTS.map((p) => p.name));
    const all = tracked();
    // The list is every tracked file, not one already narrowed to some names.
    expect(all).toContain('package.json');
    expect(all.filter((f) => TEST_NAME.test(f)).length).toBeGreaterThan(300);
    expect(notInOnePart(all, files)).toEqual([]);
    for (const [name, list] of Object.entries(files)) expect(list.length, name).toBeGreaterThan(0);
    expect(files['core-sha256']).toEqual(['core/scripts/test/sha256-run.test.mjs']);
    expect(files['core-sha256-upgrade']).toEqual(['core/scripts/test/sha256-upgrade-run.test.mjs']);
    // Nothing that the whole Vitest run has is lost by the split.
    expect([...files.courier, ...files.rest, ...files.guard].sort()).toEqual(vitestFiles(undefined).sort());
  }, 120_000);

  it('a test file that no part takes is named, whatever its ending', () => {
    const made = ['site/x.test.mjs', 'mac/y.test.js', 'format/z.spec.ts', 'guard/w.test.tsx'];
    const none = Object.fromEntries(PARTS.map((p) => [p.name, [] as string[]]));
    expect(notInOnePart([...made, 'site/helper.ts', ...Object.keys(NOT_RUN)], none)).toEqual(made.map((f) => [f, []]));
  });

  it('a test file in two parts is named, and one in one part is not', () => {
    const lists = { courier: ['a.test.ts', 'b.test.ts'], rest: ['b.test.ts'] };
    expect(notInOnePart(['a.test.ts', 'b.test.ts'], lists)).toEqual([['b.test.ts', ['courier', 'rest']]]);
  });

  it('no core or shadow file has a test name the parts would not list', () => {
    // node --test given a folder also takes these names; the lists take only *.test.*.
    const odd = tracked('core', 'shadow').filter((f) => /(^|\/)(test-[^/]*|[^/]*[-_]test|test)\.[cm]?[jt]s$/.test(f));
    expect(odd).toEqual([]);
  });
});

// The config is what scripts/check's variable reaches, so it says what it did with it, and refuses a stranger.
describe('CHECK_VITEST_PART in the Vitest config', () => {
  const list = (part: string | undefined) => {
    const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
    delete env.CHECK_REPORTS;
    delete env.CHECK_VITEST_PART;
    delete env.FORCE_COLOR;
    if (part !== undefined) env.CHECK_VITEST_PART = part;
    return spawnSync('npx', ['vitest', 'list', '--filesOnly'], { cwd: root, encoding: 'utf8', env });
  };
  const said = (text: string) => text.split('\n').filter((l) => l.includes('CHECK_VITEST_PART'));

  it.each(['courier', 'rest', 'guard'])('%s is named on one line, away from the list', (part) => {
    const r = list(part);
    expect(r.status, r.stderr).toBe(0);
    expect(said(r.stderr)).toEqual([`vitest.config.ts: CHECK_VITEST_PART=${part}, so this run has only that part's files`]);
    expect(said(r.stdout)).toEqual([]);
  }, 60_000);

  it('unset, nothing is said', () => {
    const r = list(undefined);
    expect(said(r.stdout + r.stderr)).toEqual([]);
  }, 60_000);

  it.each(['core-a', 'Courier', ''])('"%s" is refused', (part) => {
    const r = list(part);
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toContain('CHECK_VITEST_PART must be courier, rest or guard');
  }, 60_000);
});

describe('the variable after the config has read it', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  // A test that starts Vitest again, as guard/leaves-nothing.test.ts does, must not have its run narrowed too.
  it('is gone, so that a run started by a test is not narrowed', async () => {
    vi.stubEnv('CHECK_VITEST_PART', 'guard');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.resetModules();
    await import('../vitest.config.ts');
    expect(process.env.CHECK_VITEST_PART).toBeUndefined();
  });
});

const FAKE_TESTS = [
  'core/scripts/test/attrs.test.mjs',
  'core/scripts/test/hook-z.test.mjs',
  'core/scripts/test/hooks.test.mjs',
  'core/scripts/test/sha256-run.test.mjs',
  'core/scripts/test/sha256-upgrade-run.test.mjs',
  'core/scripts/test/sub/zed.test.mjs',
  'core/scripts/test/helper.mjs',
  'shadow/sample/shadow.test.mjs',
];

// A copy of scripts/check with stubs for npm, node and npx. The node stub lets only the parts table run for real.
function setup() {
  const tmp = mkdtempSync(join(tmpdir(), 'check-parts-'));
  made.push(tmp);
  mkdirSync(join(tmp, 'scripts'));
  copyFileSync(join(root, 'scripts', 'check'), join(tmp, 'scripts', 'check'));
  copyFileSync(join(root, 'scripts', 'check-parts.ts'), join(tmp, 'scripts', 'check-parts.ts'));
  chmodSync(join(tmp, 'scripts', 'check'), 0o755);
  writeFileSync(join(tmp, 'package.json'), '{"type":"module"}');
  for (const f of [...FAKE_TESTS, 'adapters/sample/deploy/wrangler.toml', 'adapters/bare/index.ts', 'examples/adapters/shown/deploy/wrangler.toml']) {
    mkdirSync(dirname(join(tmp, f)), { recursive: true });
    writeFileSync(join(tmp, f), '');
  }
  const log = join(tmp, 'calls.log');
  writeFileSync(log, '');
  const stubs = join(tmp, 'stubs');
  mkdirSync(stubs);
  for (const name of ['npm', 'node', 'npx']) {
    const real = name === 'node' ? `if [ "$1" = scripts/check-parts.ts ]; then exec '${process.execPath}' "$@"; fi\n` : '';
    writeFileSync(join(stubs, name), `#!/bin/sh\n${real}{ echo '${name}'; echo "CHECK_VITEST_PART=\${CHECK_VITEST_PART-unset}"; printf '%s\\n' "$@"; echo ---; } >> '${log}'\nexit 0\n`);
    chmodSync(join(stubs, name), 0o755);
  }
  const run = (args: string[], extra: NodeJS.ProcessEnv = {}) => {
    writeFileSync(log, '');
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${stubs}:${process.env.PATH ?? ''}`, TMPDIR: tmp };
    delete env.CHECK_REPORTS;
    delete env.CHECK_VITEST_PART;
    Object.assign(env, extra);
    const r = spawnSync('/bin/bash', [join(tmp, 'scripts', 'check'), ...args], { encoding: 'utf8', env });
    const calls = readFileSync(log, 'utf8').split('---\n').filter((c) => c !== '').map((c) => c.replace(/\n$/, '').split('\n'));
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls };
  };
  return { tmp, run };
}

const isolated = ['--import', './core/scripts/test/isolated-home.mjs', '--test'];
const isTests = (c: string[]) => (c[0] === 'npm' && c[2] === 'test') || (c[0] === 'node' && c.includes('--test'));

describe('scripts/check --part', () => {
  const testCall: Record<string, string[]> = {
    courier: ['npm', 'CHECK_VITEST_PART=courier', 'test'],
    rest: ['npm', 'CHECK_VITEST_PART=rest', 'test'],
    guard: ['npm', 'CHECK_VITEST_PART=guard', 'test'],
    'core-a': ['node', 'CHECK_VITEST_PART=unset', ...isolated, 'core/scripts/test/attrs.test.mjs', 'core/scripts/test/hook-z.test.mjs'],
    'core-b': ['node', 'CHECK_VITEST_PART=unset', ...isolated, 'core/scripts/test/hooks.test.mjs', 'core/scripts/test/sub/zed.test.mjs', 'shadow/sample/shadow.test.mjs'],
    'core-sha256': ['node', 'CHECK_VITEST_PART=unset', ...isolated, 'core/scripts/test/sha256-run.test.mjs'],
    'core-sha256-upgrade': ['node', 'CHECK_VITEST_PART=unset', ...isolated, 'core/scripts/test/sha256-upgrade-run.test.mjs'],
  };

  it('each part starts its own tests and no others', () => {
    const { run } = setup();
    for (const { name } of PARTS) {
      const r = run(['--part', name]);
      expect(r.status, `${name}: ${r.stderr}`).toBe(0);
      expect(r.calls.filter(isTests), name).toEqual([testCall[name]]);
    }
  });

  it('every command of the whole check, the test runs aside, is in exactly one part', () => {
    const { run } = setup();
    const whole = run([]);
    expect(whole.status, whole.stderr).toBe(0);
    const others = (calls: string[][]) => calls.filter((c) => !isTests(c)).map((c) => JSON.stringify(c)).sort();
    const parts = PARTS.map((p) => run(['--part', p.name]));
    expect(others(parts.flatMap((p) => p.calls))).toEqual(others(whole.calls));
    expect(others(whole.calls)).toHaveLength(5);
    expect(parts.filter((p) => p.stdout.includes('adapters/bare has no deploy/wrangler.toml'))).toHaveLength(1);
  });

  it('a variable left in the environment does not thin the whole check', () => {
    const { run } = setup();
    const r = run([], { CHECK_VITEST_PART: 'rest' });
    expect(r.calls.filter((c) => c[0] === 'npm' && c[2] === 'test')).toEqual([['npm', 'CHECK_VITEST_PART=unset', 'test']]);
  });

  it('with CHECK_REPORTS a core part writes the TAP report', () => {
    const { tmp, run } = setup();
    const reports = join(tmp, 'reports');
    const r = run(['--part', 'core-sha256'], { CHECK_REPORTS: reports });
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).toEqual([['node', 'CHECK_VITEST_PART=unset', '--import', './core/scripts/test/isolated-home.mjs', '--test',
      '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=tap', `--test-reporter-destination=${reports}/node-test.tap`,
      'core/scripts/test/sha256-run.test.mjs']]);
  });

  it('a core part with no file fails and starts nothing', () => {
    const { tmp, run } = setup();
    rmSync(join(tmp, 'core/scripts/test/sha256-run.test.mjs'));
    const r = run(['--part', 'core-sha256']);
    expect(r.status).not.toBe(0);
    expect(r.calls).toEqual([]);
  });

  it.each([[['--part', 'nope']], [['--part']], [['--part', '']], [['rest']], [['--part', 'rest', 'more']], [['--part', 'courier|rest']]])('%j is refused with 2 before anything runs', (args) => {
    const { tmp, run } = setup();
    const r = run(args, { CHECK_REPORTS: join(tmp, 'reports') });
    expect(r.status).toBe(2);
    expect(r.calls).toEqual([]);
    expect(() => readFileSync(join(tmp, 'reports'))).toThrow(/ENOENT/);
  });
});
