import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { failedTests } from './failed-tests.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
const fresh = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'failed-tests-'));
  made.push(d);
  return d;
};

/** The TAP report of node's own runner for one test file with this text. */
function tapOf(text: string): string {
  const dir = fresh();
  writeFileSync(join(dir, 'sample.test.mjs'), text);
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env['NODE_TEST_CONTEXT'];
  return spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'sample.test.mjs'], { cwd: dir, encoding: 'utf8', env }).stdout;
}
const HEAD = "import { test, describe } from 'node:test';\nimport assert from 'node:assert/strict';\n";

describe('the failed tests of a TAP report', () => {
  it('names each with what it said, and none that passed, was skipped or is still to do', () => {
    const lines = failedTests(tapOf(`${HEAD}
test('pours', () => {});
test('boils', () => assert.equal('cold', 'hot'));
test('waits', { skip: 'no urn' }, () => {});
test('later', { todo: 'next week' }, () => assert.fail('not yet'));
`));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^::error title=boils::/);
    expect(lines[0]).toContain('cold');
    expect(lines[0]).not.toContain('\n');
  });

  it('names a test inside another once, by both names, and not the one around it', () => {
    const lines = failedTests(tapOf(`${HEAD}
describe('the urn', () => {
  test('is full', () => assert.fail('it is empty'));
  test('is hot', () => {});
});
`));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^::error title=the urn > is full::/);
    expect(lines[0]).toContain('it is empty');
  });

  it('keeps the start and the end of a long text', () => {
    // Node itself cuts a text of more than 10,000 characters.
    const lines = failedTests(tapOf(`${HEAD}test('long', () => assert.fail('first' + ' x'.repeat(4000) + ' last'));\n`));
    expect(lines[0]!.length).toBeLessThan(4000);
    expect(lines[0]).toContain('first');
    expect(lines[0]).toContain(' last');
  });

  it('writes no second command and no other property, whatever a name or a text holds', () => {
    const lines = failedTests(tapOf(`${HEAD}test('a, file=x::b 100%', () => assert.fail('one\\n::error::two 5%'));\n`));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^::error title=a%2C file=x%3A%3Ab 100%25::/);
    expect(lines[0]).toContain('one%0A');
    expect(lines[0]).toContain('two 5%25');
  });

  it('says so when a report names no failed test', () => {
    expect(failedTests(tapOf(`${HEAD}test('pours', () => {});\n`))).toEqual([]);
  });
});

describe('scripts/check, when a core part fails', () => {
  function run(env: NodeJS.ProcessEnv, code: number) {
    const tmp = fresh();
    mkdirSync(join(tmp, 'scripts'));
    mkdirSync(join(tmp, 'stubs'));
    copyFileSync(join(root, 'scripts/check'), join(tmp, 'scripts/check'));
    chmodSync(join(tmp, 'scripts/check'), 0o755);
    writeFileSync(join(tmp, 'stubs/node'), `#!/bin/sh\ncase "$1" in\n  scripts/check-parts.ts) echo one.test.mjs ;;\n  scripts/failed-tests.ts) echo "named $2"; exit 1 ;;\n  *) exit ${code} ;;\nesac\n`);
    chmodSync(join(tmp, 'stubs/node'), 0o755);
    const clean: NodeJS.ProcessEnv = { ...process.env };
    delete clean['CHECK_REPORTS'];
    delete clean['GITHUB_ACTIONS'];
    const r = spawnSync('/bin/bash', [join(tmp, 'scripts/check'), '--part', 'core-a'], { encoding: 'utf8', env: { ...clean, ...env, PATH: `${tmp}/stubs:${process.env['PATH']}` } });
    return { status: r.status, out: r.stdout, reports: env['CHECK_REPORTS'] };
  }

  it('names the failed tests on GitHub, and ends with the code of the tests', () => {
    const reports = fresh();
    expect(run({ CHECK_REPORTS: reports, GITHUB_ACTIONS: 'true' }, 7)).toEqual({ status: 7, out: `named ${reports}/node-test.tap\n`, reports });
  });

  it('says nothing more anywhere else, without a report, or when all pass', () => {
    const reports = fresh();
    expect(run({ CHECK_REPORTS: reports }, 7)).toMatchObject({ status: 7, out: '' });
    expect(run({ GITHUB_ACTIONS: 'true' }, 7)).toMatchObject({ status: 7, out: '' });
    expect(run({ CHECK_REPORTS: reports, GITHUB_ACTIONS: 'true' }, 0)).toMatchObject({ status: 0, out: '' });
  });
});
