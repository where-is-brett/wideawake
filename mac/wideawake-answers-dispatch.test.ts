import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The dispatch in wideawake.ts, run for real in a throwaway copy of mac/ whose registry names a made-up project,
// so each guard is seen to act: the name pattern, the registry check, the import, the function check.
const root = join(import.meta.dirname, '..');
const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tree(name: string, moduleText: string | null, flipRegistry = false, throwingAdapter = false) {
  const t = mkdtempSync(join(tmpdir(), 'wideawake-dispatch-'));
  made.push(t);
  mkdirSync(join(t, 'mac'));
  for (const f of readdirSync(join(root, 'mac'))) {
    if (f.endsWith('.ts') && !f.endsWith('.test.ts')) cpSync(join(root, 'mac', f), join(t, 'mac', f));
  }
  for (const d of ['format', 'site', 'scripts', 'node_modules']) symlinkSync(join(root, d), join(t, d));
  // The adapters folder is a made-up one in the copy, named by WIDEAWAKE_ADAPTERS; the made-up project's folder is in it.
  const adapters = join(t, 'adapters');
  mkdirSync(join(adapters, name, 'answers'), { recursive: true });
  writeFileSync(
    join(adapters, name, 'index.ts'),
    throwingAdapter
      ? 'throw new Error("SECRET-TEXT-FROM-THE-ADAPTER");\n'
      : `export const SPOOL = ${JSON.stringify(join(t, 'spool'))};\nexport const build = () => ({});\nexport const timeZone = 'UTC';\n`,
  );
  if (moduleText !== null) writeFileSync(join(adapters, name, 'answers', 'wideawake-answers.ts'), moduleText.replaceAll('MARKER', JSON.stringify(join(t, 'imported'))));
  // The case where the registry's list differs between two calls: the project's folder is moved away just before the second read of the root.
  const flip = join(mkdtempSync(join(tmpdir(), 'wideawake-dispatch-flip-')), 'flip.mjs');
  made.push(join(flip, '..'));
  writeFileSync(
    flip,
    [
      "import fs from 'node:fs';",
      "import { syncBuiltinESMExports } from 'node:module';",
      'const real = fs.readdirSync;',
      'let reads = 0;',
      'fs.readdirSync = (p, ...rest) => {',
      `  if (String(p) === ${JSON.stringify(adapters)} && reads++ === 1) fs.renameSync(${JSON.stringify(join(adapters, name))}, ${JSON.stringify(join(t, 'moved-away'))});`,
      '  return real(p, ...rest);',
      '};',
      'syncBuiltinESMExports();',
      '',
    ].join('\n'),
  );
  const r = spawnSync('node', [...(flipRegistry ? ['--import', flip] : []), join(t, 'mac', 'wideawake.ts'), 'answers', 'one', 'two'], {
    env: { ...process.env, WIDEAWAKE_SPOOL: join(t, 'spool'), HOME: t, WIDEAWAKE_ADAPTERS: adapters },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { t, code: r.status, out: r.stdout, err: r.stderr };
}

const FIXED = 'no answers command for this project\n';
const marks = `import { writeFileSync } from 'node:fs';\nwriteFileSync(MARKER, 'x');\n`;

test('the copy is faithful: a good module is called with the arguments and the spool, and its code is the exit', () => {
  const r = tree('made-up', `${marks}export async function answersCommand(args, io) { io.out(args.join(',') + '|' + io.spool + '\\n'); io.err('e\\n'); return 7; }\n`);
  expect(r.code).toBe(7);
  expect(r.out).toBe(`one,two|${join(r.t, 'spool')}\n`);
  expect(r.err).toBe('e\n');
});

test('a name that is not lower-case letters, digits and hyphens is refused before any import', () => {
  const r = tree('Bad_Name', `${marks}export async function answersCommand() { return 0; }\n`);
  expect(r.code).toBe(2);
  expect(r.err).toBe(FIXED);
  expect(existsSync(join(r.t, 'imported'))).toBe(false);
});

test('a name the registry does not list is refused before any import', () => {
  const r = tree('made-up', `${marks}export async function answersCommand() { return 0; }\n`, true);
  expect(r.code).toBe(2);
  expect(r.err).toBe(FIXED);
  expect(existsSync(join(r.t, 'imported'))).toBe(false);
});

test('a module that fails to import gives the one fixed line, never its error text', () => {
  const r = tree('made-up', `throw new Error('SECRET-TEXT-FROM-THE-MODULE');\n`);
  expect(r.code).toBe(2);
  expect(r.err).toBe(FIXED);
  expect(r.out).toBe('');
  expect(r.err).not.toContain('SECRET');
});

test('a missing module gives the one fixed line', () => {
  const r = tree('made-up', null);
  expect(r.code).toBe(2);
  expect(r.err).toBe(FIXED);
});

test('a module with no answersCommand function gives the one fixed line, and calls nothing', () => {
  for (const body of ['export const answersCommand = 5;\n', 'export const other = 1;\n']) {
    const r = tree('made-up', body);
    expect(r.code).toBe(2);
    expect(r.err).toBe(FIXED);
  }
});

test('a command that throws gives the fixed failure line, never its text', () => {
  const r = tree('made-up', `export async function answersCommand() { throw new Error('SECRET-TEXT-FROM-THE-COMMAND'); }\n`);
  expect(r.code).toBe(1);
  expect(r.err).toBe('wideawake answers failed\n');
  expect(r.err).not.toContain('SECRET');
});

test('the spool a copy reports is the one the command is given, and nothing else is written', () => {
  const r = tree('made-up', `export async function answersCommand() { return 0; }\n`);
  expect(r.code).toBe(0);
  expect(readdirSync(r.t).sort()).toEqual(['adapters', 'format', 'mac', 'node_modules', 'scripts', 'site', 'spool']);
});

test('an adapter that fails to load gives the fixed failure line, never its text (the load is inside the guard)', () => {
  const r = tree('made-up', `export async function answersCommand() { return 0; }\n`, false, true);
  expect(r.code).toBe(1);
  expect(r.err).toBe('wideawake answers failed\n');
  expect(r.err).not.toContain('SECRET');
});
