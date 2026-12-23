import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatCounts, readCounts, readPartCounts, type Counts } from './test-count.ts';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const script = fileURLToPath(new URL('./test-count.ts', import.meta.url));

function findVitest(): string {
  let dir = repoRoot;
  for (;;) {
    const bin = join(dir, 'node_modules', '.bin', 'vitest');
    if (existsSync(bin)) return bin;
    const up = dirname(dir);
    if (up === dir) throw new Error('vitest not found');
    dir = up;
  }
}

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k === 'VITEST' || k.startsWith('VITEST_') || k === 'NODE_OPTIONS' || k === 'NODE_TEST_CONTEXT') continue;
    env[k] = v;
  }
  return env;
}

let root = '';
let real = '';

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'test-count-'));
  real = join(root, 'real');
  const nodeDir = join(root, 'fixture-node');
  const vitestDir = join(root, 'fixture-vitest');
  mkdirSync(real);
  mkdirSync(nodeDir);
  mkdirSync(vitestDir);
  writeFileSync(join(nodeDir, 'sample.mjs'), [
    "import test from 'node:test';",
    "test('passes', () => {});",
    "test('fails', () => { throw new Error('made up'); });",
    "test('skipped', { skip: true }, () => {});",
    "test('todo', { todo: true }, () => {});",
    '',
  ].join('\n'));
  writeFileSync(join(vitestDir, 'vitest.config.mjs'), 'export default { test: { globals: true } };\n');
  writeFileSync(join(vitestDir, 'load-failure.test.mjs'), "throw new Error('made-up load failure');\n");
  writeFileSync(join(vitestDir, 'sample.test.mjs'), [
    "test('passes', () => {});",
    "test('fails', () => { throw new Error('made up'); });",
    "test.skip('skipped', () => {});",
    "test.todo('todo');",
    '',
  ].join('\n'));
  // Both runners exit non-zero because of the failing test; that is expected.
  spawnSync('node', ['--test', '--test-reporter=tap', `--test-reporter-destination=${join(real, 'node-test.tap')}`, 'sample.mjs'], { cwd: nodeDir, env: cleanEnv(), stdio: 'ignore' });
  spawnSync(findVitest(), ['run', '--root', vitestDir, '--reporter=json', `--outputFile.json=${join(real, 'vitest.json')}`], { cwd: vitestDir, env: cleanEnv(), stdio: 'ignore' });
}, 120_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

function folder(name: string, files: Record<string, string>): string {
  const dir = join(root, name);
  mkdirSync(dir);
  for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
  return dir;
}

const goodTap = '1..2\n# tests 2\n# suites 0\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 50.5\n';
const goodJson = JSON.stringify({ numTotalTests: 2, numPassedTests: 2, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, testResults: [{ startTime: 1000, endTime: 1100 }] });

describe('readCounts on real reports', () => {
  it('reads the Vitest report', () => {
    const c = readCounts(real);
    expect(c.vitest).toMatchObject({ passed: 1, failed: 2, skipped: 2, total: 5 });
    expect(c.vitest.ms).toBeGreaterThanOrEqual(0);
  });
  it('reads the node:test report', () => {
    const c = readCounts(real);
    expect(c.node).toMatchObject({ passed: 1, failed: 1, skipped: 2, total: 4 });
    expect(c.node.ms).toBeGreaterThan(0);
  });
});

describe('readCounts on made-up reports', () => {
  it('Vitest time is the last file end less the first file start, and skip and todo add up', () => {
    const json = JSON.stringify({
      numTotalTests: 10, numPassedTests: 6, numFailedTests: 1, numPendingTests: 2, numTodoTests: 1,
      testResults: [{ startTime: 1000, endTime: 1500 }, { startTime: 1200, endTime: 2500 }, { startTime: 1100, endTime: 1300 }],
    });
    const c = readCounts(folder('made-up', { 'vitest.json': json, 'node-test.tap': '# tests 7\n# pass 3\n# fail 2\n# skipped 1\n# todo 1\n# duration_ms 1234.9\n' }));
    expect(c.vitest).toEqual({ passed: 6, failed: 1, skipped: 3, total: 10, ms: 1500 });
    expect(c.node).toEqual({ passed: 3, failed: 2, skipped: 2, total: 7, ms: 1235 });
  });
  it('a TAP report with earlier "# tests" lines from a test\'s own output takes the last summary block', () => {
    const tap = '# tests 3\n# pass 3\n# fail 0\n# skipped 0\n# todo 0\n# duration_ms 9\n1..2\n# tests 7\n# pass 4\n# fail 2\n# cancelled 0\n# skipped 1\n# todo 0\n# duration_ms 800.2\n';
    expect(readCounts(folder('tap-twice', { 'vitest.json': goodJson, 'node-test.tap': tap })).node).toEqual({ passed: 4, failed: 2, skipped: 1, total: 7, ms: 800 });
  });
  it('cancelled node:test tests count as failed', () => {
    const tap = '1..5\n# tests 5\n# suites 0\n# pass 2\n# fail 1\n# cancelled 2\n# skipped 0\n# todo 0\n# duration_ms 10\n';
    expect(readCounts(folder('tap-cancelled', { 'vitest.json': goodJson, 'node-test.tap': tap })).node).toEqual({ passed: 2, failed: 3, skipped: 0, total: 5, ms: 10 });
  });
  it('a Vitest file that failed to load counts as one failed test, in the total too', () => {
    const json = JSON.stringify({
      numTotalTestSuites: 3, numFailedTestSuites: 2,
      numTotalTests: 3, numPassedTests: 2, numFailedTests: 1, numPendingTests: 0, numTodoTests: 0,
      testResults: [
        { status: 'passed', assertionResults: [{ status: 'passed' }, { status: 'passed' }], startTime: 1000, endTime: 1100 },
        { status: 'failed', assertionResults: [{ status: 'failed' }], startTime: 1000, endTime: 1200 },
        { status: 'failed', assertionResults: [], message: 'made-up load error', startTime: 1000, endTime: 1050 },
      ],
    });
    expect(readCounts(folder('vitest-load-failure', { 'vitest.json': json, 'node-test.tap': goodTap })).vitest).toEqual({ passed: 2, failed: 2, skipped: 0, total: 4, ms: 200 });
  });
  it('a Vitest report with no test files has zero time', () => {
    const json = JSON.stringify({ numTotalTests: 0, numPassedTests: 0, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, testResults: [] });
    expect(readCounts(folder('empty-vitest', { 'vitest.json': json, 'node-test.tap': goodTap })).vitest).toEqual({ passed: 0, failed: 0, skipped: 0, total: 0, ms: 0 });
  });
});

describe('readCounts refuses bad folders with a one-line Error', () => {
  const oneLine = (fn: () => unknown, re: RegExp) => {
    let err: unknown;
    try { fn(); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(Error);
    const msg = (err as Error).message;
    expect(msg).toMatch(re);
    expect(msg).not.toMatch(/\n/);
  };
  it('missing vitest.json', () => {
    oneLine(() => readCounts(folder('no-json', { 'node-test.tap': goodTap })), /vitest\.json/);
  });
  it('missing node-test.tap', () => {
    oneLine(() => readCounts(folder('no-tap', { 'vitest.json': goodJson })), /node-test\.tap/);
  });
  it('missing folder', () => {
    oneLine(() => readCounts(join(root, 'does-not-exist')), /vitest\.json|node-test\.tap/);
  });
  it('malformed JSON', () => {
    oneLine(() => readCounts(folder('bad-json', { 'vitest.json': '{"numTotalTests": 2,', 'node-test.tap': goodTap })), /vitest\.json/);
  });
  it('JSON without the counts', () => {
    oneLine(() => readCounts(folder('odd-json', { 'vitest.json': '{"hello": 1}', 'node-test.tap': goodTap })), /vitest\.json/);
  });
  it('tap without # tests', () => {
    oneLine(() => readCounts(folder('bad-tap', { 'vitest.json': goodJson, 'node-test.tap': '1..2\nok 1 - a\nok 2 - b\n' })), /node-test\.tap/);
  });
  it('empty tap', () => {
    oneLine(() => readCounts(folder('empty-tap', { 'vitest.json': goodJson, 'node-test.tap': '' })), /node-test\.tap/);
  });
});

describe('formatCounts', () => {
  const c: Counts = {
    vitest: { passed: 1, failed: 1, skipped: 2, total: 4, ms: 123 },
    node: { passed: 3, failed: 0, skipped: 1, total: 4, ms: 45 },
  };
  it('prints one line per runner and one in all, exactly', () => {
    expect(formatCounts(c)).toBe([
      'Vitest: 1 passed, 1 failed, 2 skipped, 4 in all, 123 ms',
      'node:test: 3 passed, 0 failed, 1 skipped, 4 in all, 45 ms',
      'In all: 4 passed, 1 failed, 3 skipped, 8 in all',
    ].join('\n'));
  });
  it('has no trailing newline', () => {
    expect(formatCounts(c)).not.toMatch(/\n$/);
  });
});

describe('node scripts/test-count.ts', () => {
  const run = (args: string[]) => spawnSync('node', [script, ...args], { encoding: 'utf8', env: cleanEnv() });

  it('prints the three lines for real reports and exits 0 although a test failed', () => {
    const r = run([real]);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
    const lines = r.stdout.trimEnd().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^Vitest: 1 passed, 2 failed, 2 skipped, 5 in all, \d+ ms$/);
    expect(lines[1]).toMatch(/^node:test: 1 passed, 1 failed, 2 skipped, 4 in all, \d+ ms$/);
    expect(lines[2]).toBe('In all: 2 passed, 3 failed, 4 skipped, 9 in all');
  });
  it('matches formatCounts on the same folder', () => {
    expect(run([real]).stdout).toBe(`${formatCounts(readCounts(real))}\n`);
  });
  it('a missing report prints one line to stderr and exits 1', () => {
    const r = run([folder('cli-no-tap', { 'vitest.json': goodJson })]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr.trimEnd().split('\n')).toHaveLength(1);
    expect(r.stderr).toMatch(/node-test\.tap/);
  });
  it('a malformed report prints one line to stderr and exits 1', () => {
    const r = run([folder('cli-bad-json', { 'vitest.json': 'not json', 'node-test.tap': goodTap })]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr.trimEnd().split('\n')).toHaveLength(1);
    expect(r.stderr).toMatch(/vitest\.json/);
  });
  it('with no argument it prints one usage line and exits 1', () => {
    const r = run([]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr.trimEnd().split('\n')).toHaveLength(1);
    expect(r.stderr).toMatch(/^usage: node scripts\/test-count\.ts <dir>$/m);
  });
});

describe('the counts of one part', () => {
  const run = (args: string[]) => spawnSync('node', [script, ...args], { encoding: 'utf8', env: cleanEnv() });
  const vitestLine = 'Vitest: 2 passed, 0 failed, 0 skipped, 2 in all, 100 ms';
  const nodeLine = 'node:test: 2 passed, 0 failed, 0 skipped, 2 in all, 51 ms';
  const all = 'In all: 2 passed, 0 failed, 0 skipped, 2 in all';

  it.each(['courier', 'rest', 'guard'])('%s reads vitest.json alone', (part) => {
    const dir = folder(`part-${part}`, { 'vitest.json': goodJson });
    expect(formatCounts(readPartCounts(dir, part))).toBe(`${vitestLine}\n${all}`);
    expect(run([dir, '--part', part]).stdout).toBe(`${vitestLine}\n${all}\n`);
  });
  it.each(['core-a', 'core-b', 'core-sha256', 'core-sha256-upgrade'])('%s reads node-test.tap alone', (part) => {
    const dir = folder(`part-${part}`, { 'node-test.tap': goodTap });
    expect(run([dir, '--part', part]).stdout).toBe(`${nodeLine}\n${all}\n`);
  });
  it.each([['rest', { 'node-test.tap': goodTap }, /vitest\.json/], ['core-a', { 'vitest.json': goodJson }, /node-test\.tap/]] as const)('%s without its own report fails', (part, files, re) => {
    const r = run([folder(`part-lost-${part}`, files), '--part', part]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(re);
  });
  const noTestsJson = JSON.stringify({ numTotalTests: 0, numPassedTests: 0, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, testResults: [] });
  it.each([['rest', { 'vitest.json': noTestsJson }], ['core-a', { 'node-test.tap': '# tests 0\n# pass 0\n# fail 0\n' }]] as const)('%s with a report of no test exits 1 and says so', (part, files) => {
    const r = run([folder(`part-empty-${part}`, files), '--part', part]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(`the part ${part} ran no test: its report counts 0\n`);
  });
  const skippedJson = JSON.stringify({ numTotalTests: 3, numPassedTests: 0, numFailedTests: 0, numPendingTests: 2, numTodoTests: 1, testResults: [] });
  it.each([
    ['rest', { 'vitest.json': skippedJson }],
    ['core-a', { 'node-test.tap': '# tests 2\n# pass 0\n# fail 0\n# skipped 2\n' }],
  ] as const)('%s with every test skipped exits 1 and says so', (part, files) => {
    const r = run([folder(`part-skipped-${part}`, files), '--part', part]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(`the part ${part} passed no test\n`);
  });
  it('an unknown part, a lost name or a further argument is a usage line', () => {
    for (const args of [[real, '--part', 'nope'], [real, '--part'], [real, 'rest'], [real, '--part', 'rest', 'more']]) {
      const r = run(args);
      expect(r.status, args.join(' ')).toBe(1);
      expect(r.stdout).toBe('');
      expect(r.stderr).toMatch(/^usage: /);
    }
  });
});
