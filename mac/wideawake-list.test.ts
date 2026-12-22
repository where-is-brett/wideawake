import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveProject, splitGlobal } from './machine-project.ts';

const root = join(import.meta.dirname, '..');

const LIST = [
  'format=1',
  'user=someone',
  'rules_page=/tmp/x/rules.md',
  'managed_settings=/tmp/x/managed.json',
  'project.alpha.repo=/tmp/x/alpha-repo',
  'project.alpha.spool=/tmp/x/alpha-base',
  'project.alpha.site=alpha.example.test',
  'project.beta.repo=/tmp/x/beta-repo',
  'project.beta.spool=/tmp/x/beta-base',
  'project.beta.site=beta.example.test',
  'project.repoonly.repo=/tmp/x/only-repo',
  '',
].join('\n');

test('resolveProject finds alpha with its repo, base and site', () => {
  expect(resolveProject(LIST, 'alpha')).toEqual({
    id: 'alpha',
    repo: '/tmp/x/alpha-repo',
    base: '/tmp/x/alpha-base',
    site: 'alpha.example.test',
  });
});

test('resolveProject gives unknown project for an id not in the list and for a repo-only project', () => {
  expect(resolveProject(LIST, 'gamma')).toEqual({ error: 'unknown project' });
  expect(resolveProject(LIST, 'repoonly')).toEqual({ error: 'unknown project' });
});

test('resolveProject gives machine list refused for format 2 and for an unknown key', () => {
  expect(resolveProject(LIST.replace('format=1', 'format=2'), 'alpha')).toEqual({ error: 'machine list refused' });
  expect(resolveProject(`${LIST}surprise=1\n`, 'alpha')).toEqual({ error: 'machine list refused' });
});

test('splitGlobal takes both leading options', () => {
  expect(splitGlobal(['--list', '/l', '--project', 'alpha', 'lead', 'x'])).toEqual({ list: '/l', project: 'alpha', rest: ['lead', 'x'] });
});

test('splitGlobal gives usage for only one of the two options leading', () => {
  expect(splitGlobal(['--list', '/l', 'lead', 'x'])).toBe('usage');
  expect(splitGlobal(['--project', 'alpha', 'lead', 'x'])).toBe('usage');
});

test('splitGlobal leaves the options after the command untouched', () => {
  expect(splitGlobal(['build', '--project', 'alpha', '--list', '/l'])).toEqual({ rest: ['build', '--project', 'alpha', '--list', '/l'] });
  expect(splitGlobal(['lead', 'x'])).toEqual({ rest: ['lead', 'x'] });
});

test('the command with an id not in the list says unknown project and exits 2', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wideawake-list-'));
  const list = join(dir, 'machine.list');
  writeFileSync(list, LIST);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: mkdtempSync(join(tmpdir(), 'wideawake-home-')) };
  delete env['WIDEAWAKE_SPOOL'];
  const r = spawnSync('node', [join(root, 'mac', 'wideawake.ts'), '--list', list, '--project', 'gamma', 'lead', 'x'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(r.status).toBe(2);
  expect(r.stderr).toBe('unknown project: gamma\n');
});

function wideawakeRun(args: string[], opts: { script?: string; timeout?: number } = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: mkdtempSync(join(tmpdir(), 'wideawake-home-')) };
  delete env['WIDEAWAKE_SPOOL'];
  const r = spawnSync('node', [opts.script ?? join(root, 'mac', 'wideawake.ts'), ...args], { env, encoding: 'utf8', timeout: opts.timeout ?? 60_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function listFile(text: string): string {
  const list = join(mkdtempSync(join(tmpdir(), 'wideawake-list-')), 'machine.list');
  writeFileSync(list, text);
  return list;
}

test('an id of the wrong shape is refused without being printed', () => {
  const list = listFile(LIST);
  for (const bad of ['bad\u0007id', 'a'.repeat(21), 'Upper']) {
    const r = wideawakeRun(['--list', list, '--project', bad, 'lead', 'x']);
    expect(r.code).toBe(2);
    expect(r.err).toBe('unknown project\n');
  }
});

test('a list over 65536 bytes is refused', () => {
  const list = listFile(`${LIST}${'#'.repeat(70_000)}\n`);
  const r = wideawakeRun(['--list', list, '--project', 'alpha', 'lead', 'x']);
  expect(r.code).toBe(2);
  expect(r.err).toBe('machine list refused\n');
});

test('a list that is a FIFO is refused without hanging', () => {
  const fifo = join(mkdtempSync(join(tmpdir(), 'wideawake-fifo-')), 'machine.list');
  expect(spawnSync('/usr/bin/mkfifo', [fifo], { timeout: 10_000 }).status).toBe(0);
  const r = wideawakeRun(['--list', fifo, '--project', 'alpha', 'lead', 'x'], { timeout: 15_000 });
  expect(r.code).toBe(2);
  expect(r.err).toBe('machine list refused\n');
});

test('a list that group or other can write is refused, and nothing is written', () => {
  for (const mode of [0o664, 0o646]) {
    const list = listFile(LIST);
    chmodSync(list, mode);
    const home = mkdtempSync(join(tmpdir(), 'wideawake-home-'));
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
    delete env['WIDEAWAKE_SPOOL'];
    const r = spawnSync('node', [join(root, 'mac', 'wideawake.ts'), '--list', list, '--project', 'alpha', 'lead', 'x'], { env, encoding: 'utf8', timeout: 60_000 });
    expect(r.stderr).toBe('machine list refused\n');
    expect(r.status).toBe(2);
    expect(readdirSync(home)).toEqual([]);
  }
});

test('a list owned by neither root nor the running user is refused', () => {
  // The running user is made another uid for this one run: the list, owned by the real user, is then owned by someone else.
  const list = listFile(LIST);
  const home = mkdtempSync(join(tmpdir(), 'wideawake-home-'));
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  delete env['WIDEAWAKE_SPOOL'];
  const other = (process.getuid!() + 4242).toString();
  const r = spawnSync('node', ['--import', `data:text/javascript,process.getuid=()=>${other}`, join(root, 'mac', 'wideawake.ts'), '--list', list, '--project', 'alpha', 'lead', 'x'], {
    env,
    encoding: 'utf8',
    timeout: 60_000,
  });
  expect(r.stderr).toBe('machine list refused\n');
  expect(r.status).toBe(2);
  expect(readdirSync(home)).toEqual([]);
  // the same list, read as its own user, gets past the list check
  const ok = wideawakeRun(['--list', list, '--project', 'alpha', 'lead', 'x']);
  expect(ok.err).toBe('unknown project: alpha\n');
});

// A copy of mac/ whose registry names a made-up project and whose answers module prints the io it is given.
function answersTree() {
  const t = mkdtempSync(join(tmpdir(), 'wideawake-tree-'));
  mkdirSync(join(t, 'mac'));
  for (const f of readdirSync(join(root, 'mac'))) {
    if (f.endsWith('.ts') && !f.endsWith('.test.ts')) cpSync(join(root, 'mac', f), join(t, 'mac', f));
  }
  for (const d of ['format', 'site', 'scripts', 'machine', 'node_modules']) symlinkSync(join(root, d), join(t, d));
  mkdirSync(join(t, 'adapters', 'made-up', 'answers'), { recursive: true });
  writeFileSync(
    join(t, 'adapters', 'made-up', 'index.ts'),
    `export const SPOOL = ${JSON.stringify(join(t, 'single-spool'))};\nexport const defaultRepo = '/tmp/x/default';\nexport const build = () => ({});\nexport const timeZone = 'UTC';\n`,
  );
  writeFileSync(
    join(t, 'adapters', 'made-up', 'answers', 'wideawake-answers.ts'),
    `export async function answersCommand(_args: string[], io: { spool: string; project?: unknown; out: (s: string) => void }): Promise<number> {
  io.out(JSON.stringify({ hasProject: 'project' in io, project: io.project ?? null }) + '\\n');
  return 0;
}
`,
  );
  return t;
}

test('answers in the single form is given no project', () => {
  const t = answersTree();
  const r = wideawakeRun(['answers', 'x'], { script: join(t, 'mac', 'wideawake.ts') });
  expect(r.err).toBe('');
  expect(JSON.parse(r.out)).toEqual({ hasProject: false, project: null });
});

test('answers in the list form is given the id, the listed repo and the site', () => {
  const t = answersTree();
  const list = listFile(LIST.replaceAll('alpha', 'made-up').replaceAll('/tmp/x', join(t, 'listed')));
  const r = wideawakeRun(['--list', list, '--project', 'made-up', 'answers', 'x'], { script: join(t, 'mac', 'wideawake.ts') });
  expect(r.err).toBe('');
  expect(JSON.parse(r.out)).toEqual({ hasProject: true, project: { id: 'made-up', repo: join(t, 'listed', 'made-up-repo'), host: 'made-up.example.test' } });
});
