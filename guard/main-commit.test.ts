import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { commitOfMain as macRule } from '../mac/main-commit.ts';
import { commitOfMain } from './main-commit.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';
import { DEV_TOOLS } from '../core/scripts/test/dev-tools.mjs';

afterEach(cleanTmp);

const here = import.meta.dirname;
const read = (file: string): string => readFileSync(join(here, file), 'utf8');

/** The rule as a file writes it: from its first constant to the end of commitOfMain. */
function ruleIn(file: string): string {
  const text = read(file);
  const from = text.indexOf('const LIST_MAIN');
  const last = text.indexOf('export function commitOfMain');
  const to = text.indexOf('\n}\n', last);
  expect([from, last, to].every((n) => n > 0), file).toBe(true);
  return text.slice(from, to);
}

describe('the rule for main, repeated in the guard', () => {
  test('is the rule of the Mac side, letter for letter', () => {
    expect(ruleIn('main-commit.ts')).toBe(ruleIn('../mac/main-commit.ts'));
  });

  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const line = (id: string, rest = 'commit refs/heads/main ') => `${id} ${rest}\n`;
  test.each([
    ['main', line(A), `${A} refs/heads/main\n`, A],
    ['nothing listed', '', `${A} refs/heads/main\n`, null],
    ['a tag object', line(A, 'tag refs/heads/main '), `${A} refs/heads/main\n`, null],
    ['a symbolic ref', line(A, 'commit refs/heads/main refs/heads/x'), `${A} refs/heads/main\n`, null],
    ['Main beside main', line(B, 'commit refs/heads/Main ') + line(A), `${A} refs/heads/main\n`, null],
    ['a lookup that disagrees', line(A), `${B} refs/heads/main\n`, null],
  ])('%s: both give the same, with the same two calls', (_name, listed, lookedUp, wanted) => {
    const ask = (rule: typeof commitOfMain) => {
      const calls: string[][] = [];
      const git = (args: string[]) => {
        calls.push(args);
        return calls.length === 1 ? listed : lookedUp;
      };
      try {
        return { commit: rule(git), error: null, calls };
      } catch (e) {
        return { commit: null, error: (e as Error).message, calls };
      }
    };
    expect(ask(commitOfMain)).toEqual(ask(macRule));
    expect(ask(commitOfMain).commit).toBe(wanted);
  });

  test('takes main, and not a tag named refs/heads/main once main is gone', () => {
    const repo = join(makeTmp('main-commit'), 'repo');
    mkdirSync(repo);
    const git = (...args: string[]): string => execFileSync('/usr/bin/git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe', env: { PATH: '/usr/bin:/bin', HOME: repo, ...DEV_TOOLS } });
    git('init', '-q', '-b', 'main');
    git('config', 'gc.auto', '0');
    git('config', 'maintenance.auto', 'false');
    git('config', 'user.name', 't');
    git('config', 'user.email', 't@example.invalid');
    writeFileSync(join(repo, 'a.txt'), 'a');
    git('add', 'a.txt');
    git('commit', '-q', '-m', 'a');
    const main = git('rev-parse', 'HEAD').trim();
    expect(commitOfMain((args) => git(...args))).toBe(main);
    git('update-ref', 'refs/tags/refs/heads/main', main);
    git('update-ref', '-d', 'refs/heads/main');
    expect(git('rev-parse', '--verify', 'refs/heads/main').trim()).toBe(main);
    expect(() => commitOfMain((args) => git(...args))).toThrow('refs/heads/main is not a commit');
  });
});

// The guard is installed on its own: only its .ts files, without the tests and their helper, are there when it runs.
describe('what the guard imports', () => {
  const installed = readdirSync(here).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts') && n !== 'test-tmp.ts');
  /** Every import of a text that an installed guard could not follow, or that this scan cannot read. */
  const wrongIn = (text: string): string[] => {
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const named = [...code.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*(['"])([^'"\n]+)\1/g)].map((m) => m[2]!);
    const unread = [...code.matchAll(/\bimport\s*\((?!\s*['"]).*|\b(?:createRequire|require)\s*\(.*/g)].map((m) => m[0]);
    return [...named.filter((path) => !path.startsWith('node:') && !(path.startsWith('./') && installed.includes(path.slice(2)))), ...unread];
  };

  test('is there once it is installed', () => {
    expect(installed).toEqual(expect.arrayContaining(['cli.ts', 'copy.ts', 'main-commit.ts', 'restore.ts']));
    for (const f of installed) expect(wrongIn(read(f)), f).toEqual([]);
  });

  test.each([
    "import { a } from '../mac/main-commit.ts';",
    "import '../mac/main-commit.ts';",
    "import { a } from './client.mjs';",
    "import { a } from './test-tmp.ts';",
    "import { a } from './gone.ts';",
    'await import(`../mac/main-commit.ts`);',
    "await import(/* x */ '../mac/main-commit.ts');",
    'await import(path);',
    "createRequire(import.meta.url)('../mac/main-commit.ts');",
  ])('the scan finds %s', (text) => {
    expect(wrongIn(text)).toHaveLength(1);
  });
});
