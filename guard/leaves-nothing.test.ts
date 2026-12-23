import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, matchesGlob } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import config from '../vitest.config.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SETUP = 'guard/fixtures/own-tmp.ts';

type Project = { test: { name: string; include: string[]; exclude: string[]; setupFiles?: string[] } };

test("every guard test file, and the guard's installer test, runs with a temp folder of its own that must be empty at the end", () => {
  const files = [
    ...readdirSync(join(root, 'guard'), { recursive: true, encoding: 'utf8' }).filter((n) => n.endsWith('.test.ts')).map((n) => `guard/${n}`),
    'mac/install/guard-install.test.ts',
  ];
  expect(files).toContain('guard/leaves-nothing.test.ts');
  const projects = config.test!.projects as unknown as Project[];
  for (const file of files) {
    const runs = projects.filter((p) => p.test.include.some((g) => matchesGlob(file, g)) && !p.test.exclude.some((g) => matchesGlob(file, g)));
    expect(runs.length, `the projects that run ${file}`).toBe(1);
    expect(runs[0]!.test.setupFiles ?? [], file).toContain(SETUP);
  }
  // And in this very run.
  expect(basename(tmpdir())).toMatch(/^own-/);
  expect(process.env.TMPDIR).toBe(tmpdir());
});

test('a test file that leaves a file behind fails, and the message names the file', () => {
  const tmp = makeTmp('planted');
  try {
    const report = join(tmp, 'report.json');
    const vitest = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
    const args = [vitest, 'run', '--config', 'guard/fixtures/leaves/vitest.config.ts', '--reporter=default', '--reporter=json', `--outputFile.json=${report}`];
    const run = spawnSync(process.execPath, args, { cwd: root, env: { ...process.env, TMPDIR: tmp }, encoding: 'utf8', timeout: 50_000 });
    const output = `${run.stdout}\n${run.stderr}`;
    expect(run.status, output).toBe(1);
    expect(output).toContain('left-behind-by-the-planted-file');
    const results = (JSON.parse(readFileSync(report, 'utf8')) as { testResults: { name: string; status: string; message: string; assertionResults: { status: string }[] }[] }).testResults;
    const seen = Object.fromEntries(results.map((r) => [basename(r.name), { file: r.status, rows: r.assertionResults.map((a) => a.status) }]));
    // The two files that leave something: their own row passes, only the check after it fails. The control, which cleans up, passes.
    expect(seen).toEqual({
      'planted.fixture.ts': { file: 'failed', rows: ['passed'] },
      'locked.fixture.ts': { file: 'failed', rows: ['passed'] },
      'clean.fixture.ts': { file: 'passed', rows: ['passed'] },
    });
    expect(results.find((r) => r.name.endsWith('planted.fixture.ts'))!.message).toContain('left-behind-by-the-planted-file');
    // What cannot be removed is named all the same.
    expect(results.find((r) => r.name.endsWith('locked.fixture.ts'))!.message).toContain('left in the temp folder: locked-and-left-behind');
  } finally {
    cleanTmp();
  }
});
