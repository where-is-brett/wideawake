import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configDefaults } from 'vitest/config';

const realCheck = fileURLToPath(new URL('./check', import.meta.url));

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

// A stub records one call as: its name, a CPU_TIMING_OFF line, then one argument per line, then ---.
function setup(): { tmp: string; log: string; stubs: string } {
  const tmp = mkdtempSync(join(tmpdir(), 'check-reports-'));
  made.push(tmp);
  mkdirSync(join(tmp, 'scripts'));
  copyFileSync(realCheck, join(tmp, 'scripts', 'check'));
  chmodSync(join(tmp, 'scripts', 'check'), 0o755);
  mkdirSync(join(tmp, 'adapters', 'sample', 'deploy'), { recursive: true });
  writeFileSync(join(tmp, 'adapters', 'sample', 'deploy', 'wrangler.toml'), '');
  const log = join(tmp, 'calls.log');
  writeFileSync(log, '');
  const stubs = join(tmp, 'stubs');
  mkdirSync(stubs);
  for (const name of ['npm', 'node', 'npx']) {
    writeFileSync(join(stubs, name), `#!/bin/sh\n{ echo '${name}'; echo "CPU_TIMING_OFF=\${CPU_TIMING_OFF-unset}"; printf '%s\\n' "$@"; echo ---; } >> '${log}'\nexit 0\n`);
    chmodSync(join(stubs, name), 0o755);
  }
  return { tmp, log, stubs };
}

// /bin/bash is 3.2 on macOS: the oldest bash the script must run under.
function runCheck(tmp: string, stubs: string, reports: string | undefined) {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${stubs}:${process.env.PATH ?? ''}`, TMPDIR: tmp };
  delete env.CHECK_REPORTS;
  delete env.CPU_TIMING_OFF;
  if (reports !== undefined) env.CHECK_REPORTS = reports;
  return spawnSync('/bin/bash', [join(tmp, 'scripts', 'check')], { encoding: 'utf8', env });
}

function calls(log: string): string[][] {
  return readFileSync(log, 'utf8').split('---\n').filter((c) => c !== '').map((c) => c.replace(/\n$/, '').split('\n'));
}

// scripts/check starts both node --test runs with the isolated home.
const isolated = ['--import', './core/scripts/test/isolated-home.mjs'];
const isNodeTest = (c: string[]) => c[0] === 'node' && c.includes('--test');
const plainNodeTest = ['node', 'CPU_TIMING_OFF=unset', ...isolated, '--test', 'core/scripts/test/', 'shadow/'];
const reportsNodeTest = (reports: string) => [
  'node', 'CPU_TIMING_OFF=unset', ...isolated, '--test',
  '--test-reporter=spec', '--test-reporter-destination=stdout',
  '--test-reporter=tap', `--test-reporter-destination=${reports}/node-test.tap`,
  'core/scripts/test/', 'shadow/',
];

function withoutNodeTest(all: string[][]) {
  return all.filter((c) => !isNodeTest(c));
}

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const smallFile = 'format/no-raw-invisible.test.ts';

function nestedRun(reports: string | undefined) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.CHECK_REPORTS;
  if (reports !== undefined) env.CHECK_REPORTS = reports;
  // Plain text on every machine: colour codes would split the summary the rows look for.
  delete env.FORCE_COLOR;
  // Vitest prints differently, and without colour, when one of these says that a program runs it.
  delete env.CLAUDECODE;
  delete env.AI_AGENT;
  env.NO_COLOR = '1';
  return spawnSync('npx', ['vitest', 'run', '--config', 'vitest.config.ts', smallFile], { cwd: repoRoot, encoding: 'utf8', env });
}

describe('reportOptions', () => {
  it('returns nothing when the setting is unset', async () => {
    const m = await import('../vitest.config.ts');
    expect(m.reportOptions({})).toEqual({});
  });

  it('returns nothing when the setting is empty', async () => {
    const m = await import('../vitest.config.ts');
    expect(m.reportOptions({ CHECK_REPORTS: '' })).toEqual({});
  });

  it('returns the default and json reporters and the json file when set', async () => {
    const m = await import('../vitest.config.ts');
    expect(m.reportOptions({ CHECK_REPORTS: '/some/dir' })).toEqual({
      reporters: [...configDefaults.reporters, 'json'],
      outputFile: { json: '/some/dir/vitest.json' },
    });
  });

  it('keeps every one of vitest\'s own default reporters', async () => {
    const m = await import('../vitest.config.ts');
    const opts = m.reportOptions({ ...process.env, CHECK_REPORTS: '/some/dir' }) as { reporters?: string[] };
    const got = opts.reporters ?? [];
    for (const r of configDefaults.reporters) expect(got).toContain(r);
    expect(got).toContain('json');
  });
});

describe('scripts/check reports', () => {
  it('A: CHECK_REPORTS unset gives exactly the old commands, in order', () => {
    const { tmp, log, stubs } = setup();
    const r = runCheck(tmp, stubs, undefined);
    expect(r.status, r.stderr).toBe(0);
    expect(calls(log)).toEqual([
      ['npm', 'CPU_TIMING_OFF=unset', 'run', 'typecheck'],
      ['npm', 'CPU_TIMING_OFF=1', 'test'],
      ['node', 'CPU_TIMING_OFF=unset', 'scripts/no-project-names.ts'],
      ['node', 'CPU_TIMING_OFF=unset', 'scripts/installed-files.ts'],
      plainNodeTest,
      ['npx', 'CPU_TIMING_OFF=unset', '--no-install', 'wrangler', 'deploy', '--dry-run', '--outdir', `${tmp}/wideawake-dry/sample`, '--config', 'adapters/sample/deploy/wrangler.toml'],
    ]);
    expect(existsSync(join(tmp, 'reports'))).toBe(false);
  });

  it('B: CHECK_REPORTS=<dir> calls npm with exactly test and puts the TAP flags on node --test', () => {
    const { tmp, log, stubs } = setup();
    const reports = join(tmp, 'reports');
    const r = runCheck(tmp, stubs, reports);
    expect(r.status, r.stderr).toBe(0);
    const all = calls(log);
    expect(all.map((c) => c[0])).toEqual(['npm', 'npm', 'node', 'node', 'node', 'npx']);
    const npmTest = all.filter((c) => c[0] === 'npm' && c[2] === 'test');
    expect(npmTest).toEqual([['npm', 'CPU_TIMING_OFF=1', 'test']]);
    const nodeTest = all.filter(isNodeTest);
    expect(nodeTest).toHaveLength(1);
    expect(nodeTest[0]).toEqual(reportsNodeTest(reports));
    expect(existsSync(reports)).toBe(true);
  });

  it('B: every other command is exactly as without the setting', () => {
    const { tmp, log, stubs } = setup();
    const r = runCheck(tmp, stubs, join(tmp, 'reports'));
    expect(r.status, r.stderr).toBe(0);
    expect(withoutNodeTest(calls(log))).toEqual([
      ['npm', 'CPU_TIMING_OFF=unset', 'run', 'typecheck'],
      ['npm', 'CPU_TIMING_OFF=1', 'test'],
      ['node', 'CPU_TIMING_OFF=unset', 'scripts/no-project-names.ts'],
      ['node', 'CPU_TIMING_OFF=unset', 'scripts/installed-files.ts'],
      ['npx', 'CPU_TIMING_OFF=unset', '--no-install', 'wrangler', 'deploy', '--dry-run', '--outdir', `${tmp}/wideawake-dry/sample`, '--config', 'adapters/sample/deploy/wrangler.toml'],
    ]);
  });

  it('a scripts/check whose node --test runs lack the isolated home is caught, with and without the setting', () => {
    const { tmp, log, stubs } = setup();
    const file = join(tmp, 'scripts', 'check');
    const text = readFileSync(file, 'utf8');
    const cut = text.split(' --import ./core/scripts/test/isolated-home.mjs').join('');
    expect(text.length - cut.length).toBe(2 * ' --import ./core/scripts/test/isolated-home.mjs'.length);
    writeFileSync(file, cut);
    expect(runCheck(tmp, stubs, undefined).status).toBe(0);
    const plain = calls(log).filter(isNodeTest);
    expect(plain).toHaveLength(1);
    expect(plain[0]).not.toEqual(plainNodeTest);
    expect(plain[0]).not.toContain('--import');
    writeFileSync(log, '');
    const reports = join(tmp, 'reports');
    expect(runCheck(tmp, stubs, reports).status).toBe(0);
    const withReports = calls(log).filter(isNodeTest);
    expect(withReports).toHaveLength(1);
    expect(withReports[0]).not.toEqual(reportsNodeTest(reports));
    expect(withReports[0]).not.toContain('--import');
  });

  it('C: CHECK_REPORTS set to an empty string behaves as unset', () => {
    const a = setup();
    expect(runCheck(a.tmp, a.stubs, undefined).status).toBe(0);
    const c = setup();
    const r = runCheck(c.tmp, c.stubs, '');
    expect(r.status, r.stderr).toBe(0);
    const norm = (tmp: string, log: string) => readFileSync(log, 'utf8').split(tmp).join('<tmp>');
    expect(norm(c.tmp, c.log)).toBe(norm(a.tmp, a.log));
    expect(existsSync(join(c.tmp, 'reports'))).toBe(false);
  });
});

describe('a real nested Vitest run', () => {
  it('with CHECK_REPORTS set writes vitest.json, keeps the default summary, and test-count reads it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'check-reports-nested-'));
    made.push(dir);
    const r = nestedRun(dir);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(existsSync(join(dir, 'vitest.json'))).toBe(true);
    expect(r.stdout + r.stderr).toMatch(/Test Files\s+1 passed/);
    const json = JSON.parse(readFileSync(join(dir, 'vitest.json'), 'utf8'));
    expect(json.numPassedTests).toBeGreaterThan(0);
    writeFileSync(join(dir, 'node-test.tap'), '# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1\n');
    const c = spawnSync('node', ['scripts/test-count.ts', dir], { cwd: repoRoot, encoding: 'utf8' });
    expect(c.status, c.stderr).toBe(0);
    expect(c.stdout).toContain(`Vitest: ${json.numPassedTests} passed, 0 failed, 0 skipped, ${json.numTotalTests} in all`);
  }, 120_000);

  it.each([['unset', undefined], ['empty', '']])('with CHECK_REPORTS %s writes no vitest.json and keeps the default summary', (_name, value) => {
    const dir = mkdtempSync(join(tmpdir(), 'check-reports-nested-'));
    made.push(dir);
    const r = nestedRun(value);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout + r.stderr).toMatch(/Test Files\s+1 passed/);
    expect(existsSync(join(dir, 'vitest.json'))).toBe(false);
    expect(existsSync(join(repoRoot, 'vitest.json'))).toBe(false);
  }, 120_000);
});
