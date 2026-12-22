import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const GIT_ENV = { PATH: '/usr/bin:/bin' };
const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (label: string): string => {
  const d = mkdtempSync(join(tmpdir(), `wideawake-${label}-`));
  made.push(d);
  return d;
};

function wideawakeRun(args: string[], spool: string, adapters?: string) {
  const r = spawnSync('node', [join(root, 'mac', 'wideawake.ts'), ...args], {
    env: { ...process.env, WIDEAWAKE_SPOOL: spool, HOME: temp('home'), ...(adapters === undefined ? {} : { WIDEAWAKE_ADAPTERS: adapters }) },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

// A made-up adapter root in $TMPDIR; `body` is the text inside the made-up answersCommand(args), which gets the argument list the dispatch passes.
function madeUpAdapters(body: string): string {
  const adapters = temp('adapters');
  mkdirSync(join(adapters, 'made-up', 'answers'), { recursive: true });
  writeFileSync(
    join(adapters, 'made-up', 'index.ts'),
    `export const SPOOL = ${JSON.stringify(join(adapters, 'spool'))};\nexport const defaultRepo = ${JSON.stringify(join(adapters, 'repo'))};\nexport const build = () => ({});\nexport const timeZone = 'UTC';\n`,
  );
  writeFileSync(join(adapters, 'made-up', 'answers', 'wideawake-answers.ts'), `export async function answersCommand(args: string[]): Promise<number> {\n${body}\n}\n`);
  return adapters;
}

test('a bad answers command exits 2', () => {
  const spool = temp('spool');
  // The made-up command returns 2 for any argument list other than none, `--repo <one value>` or `--now <iso time>`; it writes nothing.
  const adapters = madeUpAdapters(
    [
      '  if (args.length === 0) return 0;',
      "  if (args.length === 2 && args[0] === '--repo' && !args[1]!.startsWith('--')) return 0;",
      "  if (args.length === 2 && args[0] === '--now' && /^\\d{4}-\\d{2}-\\d{2}T/.test(args[1]!) && !Number.isNaN(Date.parse(args[1]!))) return 0;",
      '  return 2;',
    ].join('\n'),
  );
  expect(wideawakeRun(['answers', 'extra'], spool, adapters).code).toBe(2);
  expect(wideawakeRun(['answers', '--repo'], spool, adapters).code).toBe(2);
  expect(wideawakeRun(['answers', 'landed'], spool, adapters).code).toBe(2);
  expect(wideawakeRun(['answers', 'landed', 'nothex', '0123456789ABCDEFGHJKMNPQRS'], spool, adapters).code).toBe(2);
  expect(wideawakeRun(['answers', '--now', 'x'], spool, adapters).code).toBe(2);
  expect(readdirSync(spool)).toEqual([]);
});

test('answers with an empty spool exits 0 and prints nothing', () => {
  const spool = temp('spool');
  const repo = temp('repo');
  const g = (...a: string[]) =>
    spawnSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { env: GIT_ENV });
  g('init', '-q', '-b', 'main');
  g('commit', '-q', '--allow-empty', '-m', 'one');
  // A made-up adapter with an answers command that reads nothing and writes nothing.
  const adapters = temp('adapters');
  mkdirSync(join(adapters, 'made-up', 'answers'), { recursive: true });
  writeFileSync(
    join(adapters, 'made-up', 'index.ts'),
    `export const SPOOL = ${JSON.stringify(join(adapters, 'spool'))};\nexport const defaultRepo = ${JSON.stringify(repo)};\nexport const build = () => ({});\nexport const timeZone = 'UTC';\n`,
  );
  writeFileSync(join(adapters, 'made-up', 'answers', 'wideawake-answers.ts'), `export async function answersCommand(): Promise<number> {\n  return 0;\n}\n`);
  const r = wideawakeRun(['answers', '--repo', repo], spool, adapters);
  expect(r.code).toBe(0);
  expect(r.out).toBe('');
  expect(r.err).toBe('');
  expect(readdirSync(spool)).toEqual([]);
});

test('the dispatch checks the name before any import, and a failure prints one fixed line', () => {
  const source = readFileSync(join(root, 'mac', 'wideawake.ts'), 'utf8');
  expect(source).toContain('^[a-z0-9-]+$');
  expect(source).toContain('projects().includes');
  expect(source).toContain('no answers command for this project');
  expect(source.indexOf('projects().includes(name)')).toBeLessThan(source.indexOf('wideawake-answers.ts'));
});

test('a failure after the dispatch prints one fixed line, never the error text, and exits 1', () => {
  const dir = temp('blocked');
  writeFileSync(join(dir, 'file'), 'x');
  const adapters = madeUpAdapters("  throw new Error('made-up failure text');");
  const r = wideawakeRun(['answers'], join(dir, 'file', 'sub'), adapters);
  expect(r.code).toBe(1);
  expect(r.err).toBe('wideawake answers failed\n');
  expect(r.out).toBe('');
});
