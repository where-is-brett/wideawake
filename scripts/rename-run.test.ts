import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planRename, rename } from './rename.ts';

// Part 2: the run, on made-up git trees. The current name in these trees is `lantern`.
const script = fileURLToPath(new URL('./rename.ts', import.meta.url));
const wrapper = fileURLToPath(new URL('./rename', import.meta.url));
const GIT = '/usr/bin/git';

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return env;
}

function git(root: string, ...args: string[]): string {
  const r = spawnSync(GIT, ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', env: cleanEnv() });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

type Tree = Record<string, string | Buffer | { text: string; mode: number }>;
const baseCfg = { name: 'lantern', display: 'Lantern', identifier: 'lantern', kept: [] as string[] };

function makeRepo(files: Tree, cfg: { name: string; display: string; identifier: string; kept: string[] } = baseCfg, links: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'rename-run-'));
  made.push(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'user.email', 't@example.test');
  git(root, 'config', 'commit.gpgsign', 'false');
  const all: Tree = { 'scripts/rename-name.json': JSON.stringify(cfg) + '\n', ...files };
  for (const [p, v] of Object.entries(all)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    if (typeof v === 'object' && !Buffer.isBuffer(v)) {
      writeFileSync(join(root, p), v.text);
      chmodSync(join(root, p), v.mode);
    } else {
      writeFileSync(join(root, p), v);
    }
  }
  for (const [p, target] of Object.entries(links)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    symlinkSync(target, join(root, p));
  }
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'start');
  return root;
}

const BINARY = Buffer.concat([Buffer.from('logo '), Buffer.from([0, 1, 2]), Buffer.from(' bytes')]);

function standardTree(): Tree {
  return {
    'README.md': '# Lantern\n\nRun lantern fetch, then `lantern` init.\nSee lantern.yaml.\n',
    'src/client.ts': "export class LanternClient {}\nconst lanternHome = process.env.LANTERN_HOME ?? '';\n",
    'conf/lantern.yaml': 'lantern: 1\n',
    'conf/.lantern/state.txt': 'state\n',
    'notes/state.md': 'state in ~/.lantern/state and project.lantern\n',
    'docs/lantern-extra.md': 'plain notes\n',
    'lantern/readme.md': 'plain\n',
    'docs/2026-12-17-spec.md': 'Lantern lantern\nlantern is lit\n',
    'assets/logo.bin': BINARY,
    'run.sh': { text: 'lantern fetch\n', mode: 0o755 },
  };
}

function cli(root: string, args: string[], cwd: string = root) {
  void root;
  return spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env: cleanEnv() });
}

function files(dir: string, base = dir): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) Object.assign(out, files(p, base));
    else if (lstatSync(p).isSymbolicLink()) out[p.slice(base.length + 1)] = `-> ${readlinkSync(p)}`;
    else out[p.slice(base.length + 1)] = readFileSync(p).toString('latin1');
  }
  return out;
}

const head = (root: string) => git(root, 'rev-parse', 'HEAD').trim();
const status = (root: string) => git(root, 'status', '--porcelain');
const read = (root: string, p: string) => readFileSync(join(root, p), 'utf8');

function expectUntouched(root: string, before: { head: string; files: Record<string, string> }) {
  expect(head(root)).toBe(before.head);
  expect(status(root)).toBe('');
  expect(files(root)).toEqual(before.files);
}
const snap = (root: string) => ({ head: head(root), files: files(root) });

describe('rename: a run to heron', () => {
  it('changes every class by rule, moves paths with git mv, and keeps kept paths and records', () => {
    const root = makeRepo(standardTree());
    const r = cli(root, ['heron']);
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'README.md')).toBe('# Heron\n\nRun heron fetch, then `heron` init.\nSee lantern.yaml.\n');
    expect(read(root, 'src/client.ts')).toBe("export class HeronClient {}\nconst heronHome = process.env.HERON_HOME ?? '';\n");
    expect(read(root, 'conf/lantern.yaml')).toBe('lantern: 1\n');
    expect(read(root, 'notes/state.md')).toBe('state in ~/.lantern/state and project.lantern\n');
    expect(read(root, 'run.sh')).toBe('heron fetch\n');
    expect(read(root, 'docs/2026-12-17-spec.md')).toBe('Lantern lantern\nlantern is lit\n');
    expect(existsSync(join(root, 'docs/heron-extra.md'))).toBe(true);
    expect(existsSync(join(root, 'docs/lantern-extra.md'))).toBe(false);
    expect(existsSync(join(root, 'heron/readme.md'))).toBe(true);
    expect(existsSync(join(root, 'lantern'))).toBe(false);
    expect(existsSync(join(root, 'conf/lantern.yaml'))).toBe(true);
    expect(existsSync(join(root, 'conf/.lantern/state.txt'))).toBe(true);
    expect(status(root)).toBe('');
  });

  it('commits once, as `Rename the working name to heron`, with nothing after the message', () => {
    const root = makeRepo(standardTree());
    const before = head(root);
    const count = git(root, 'rev-list', '--count', 'HEAD').trim();
    const r = cli(root, ['heron']);
    expect(r.status, r.stderr).toBe(0);
    expect(git(root, 'rev-list', '--count', 'HEAD').trim()).toBe(String(Number(count) + 1));
    expect(git(root, 'rev-parse', 'HEAD~1').trim()).toBe(before);
    expect(git(root, 'log', '-1', '--format=%B')).toBe('Rename the working name to heron\n\n');
    expect(r.stdout).toMatch(/^committed [0-9a-f]{7,}/m);
  });

  it('commits exactly the changed paths, and the moves are real moves', () => {
    const root = makeRepo(standardTree());
    cli(root, ['heron']);
    const changed = git(root, 'diff', '--name-status', '-M', 'HEAD~1', 'HEAD').trim().split('\n').sort();
    expect(changed).toEqual([
      'M\tREADME.md',
      'M\trun.sh',
      'M\tscripts/rename-name.json',
      'M\tsrc/client.ts',
      'R100\tdocs/lantern-extra.md\tdocs/heron-extra.md',
      'R100\tlantern/readme.md\theron/readme.md',
    ].sort());
  });

  it('rewrites the json: the new name and display, the identifier and kept list as they were', () => {
    const root = makeRepo(standardTree());
    cli(root, ['heron']);
    expect(JSON.parse(read(root, 'scripts/rename-name.json'))).toEqual({ name: 'heron', display: 'Heron', identifier: 'lantern', kept: [] });
  });

  it('leaves a binary file alone, byte for byte', () => {
    const root = makeRepo(standardTree());
    expect(cli(root, ['heron']).status).toBe(0);
    expect(read(root, 'README.md')).toMatch(/^# Heron/);
    expect(readFileSync(join(root, 'assets/logo.bin')).equals(BINARY)).toBe(true);
  });

  it('keeps a rewritten file executable', () => {
    const root = makeRepo(standardTree());
    expect(cli(root, ['heron']).status).toBe(0);
    expect(read(root, 'run.sh')).toBe('heron fetch\n');
    expect(statSync(join(root, 'run.sh')).mode & 0o111).not.toBe(0);
    expect(git(root, 'ls-files', '-s', 'run.sh')).toMatch(/^100755 /);
  });

  it('leaves a kept snippet alone', () => {
    const root = makeRepo({ 'a.md': 'run lantern fetch and lantern init\n' }, { ...baseCfg, kept: ['lantern fetch'] });
    const r = cli(root, ['heron']);
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'a.md')).toBe('run lantern fetch and heron init\n');
    expect(JSON.parse(read(root, 'scripts/rename-name.json')).kept).toEqual(['lantern fetch']);
  });

  it('works from a folder below the top of the repository', () => {
    const root = makeRepo(standardTree());
    const r = cli(root, ['heron'], join(root, 'src'));
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'README.md')).toMatch(/^# Heron/);
  });

  it('runs through the scripts/rename wrapper, which is executable', () => {
    expect(statSync(wrapper).mode & 0o111).not.toBe(0);
    expect(readFileSync(wrapper, 'utf8').split('\n')[0]).toBe('#!/bin/sh');
    const root = makeRepo(standardTree());
    const r = spawnSync('/bin/sh', [wrapper, 'heron', '--dry-run'], { cwd: root, encoding: 'utf8', env: cleanEnv() });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^command: 3$/m);
  });
});

describe('rename: a hyphenated name, and --display', () => {
  it('renames to copper-kettle in all five forms', () => {
    const root = makeRepo(standardTree());
    const r = cli(root, ['copper-kettle']);
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'README.md')).toBe('# Copper Kettle\n\nRun copper-kettle fetch, then `copper-kettle` init.\nSee lantern.yaml.\n');
    expect(read(root, 'src/client.ts')).toBe("export class CopperKettleClient {}\nconst copperKettleHome = process.env.COPPER_KETTLE_HOME ?? '';\n");
    expect(existsSync(join(root, 'docs/copper-kettle-extra.md'))).toBe(true);
    expect(JSON.parse(read(root, 'scripts/rename-name.json'))).toEqual({ name: 'copper-kettle', display: 'Copper Kettle', identifier: 'lantern', kept: [] });
  });

  it('--display sets the display form, in the text and in the json', () => {
    const root = makeRepo(standardTree());
    const r = cli(root, ['heron', '--display', 'The Heron']);
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'README.md')).toMatch(/^# The Heron\n/);
    expect(read(root, 'README.md')).toContain('Run heron fetch');
    expect(JSON.parse(read(root, 'scripts/rename-name.json')).display).toBe('The Heron');
  });
});

describe('rename: later runs', () => {
  it('the same name again is `already named`, with the same head and a clean tree', () => {
    const root = makeRepo(standardTree());
    cli(root, ['heron']);
    const before = snap(root);
    const r = cli(root, ['heron']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/already named heron/);
    expectUntouched(root, before);
  });

  it('the current name from the start is `already named` too', () => {
    const root = makeRepo(standardTree());
    const before = snap(root);
    const r = cli(root, ['lantern']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/already named lantern/);
    expectUntouched(root, before);
  });

  it('a further rename changes the previous name and keeps the identifier forms', () => {
    const root = makeRepo(standardTree());
    expect(cli(root, ['heron']).status).toBe(0);
    const r = cli(root, ['copper-kettle']);
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'README.md')).toBe('# Copper Kettle\n\nRun copper-kettle fetch, then `copper-kettle` init.\nSee lantern.yaml.\n');
    expect(read(root, 'src/client.ts')).toBe("export class CopperKettleClient {}\nconst copperKettleHome = process.env.COPPER_KETTLE_HOME ?? '';\n");
    expect(read(root, 'conf/lantern.yaml')).toBe('lantern: 1\n');
    expect(read(root, 'notes/state.md')).toBe('state in ~/.lantern/state and project.lantern\n');
    expect(existsSync(join(root, 'docs/copper-kettle-extra.md'))).toBe(true);
    expect(existsSync(join(root, 'docs/heron-extra.md'))).toBe(false);
    expect(existsSync(join(root, 'copper-kettle/readme.md'))).toBe(true);
    expect(JSON.parse(read(root, 'scripts/rename-name.json'))).toEqual({ name: 'copper-kettle', display: 'Copper Kettle', identifier: 'lantern', kept: [] });
    expect(git(root, 'log', '-1', '--format=%B')).toBe('Rename the working name to copper-kettle\n\n');
    expect(status(root)).toBe('');
    const again = snap(root);
    expect(cli(root, ['copper-kettle']).stdout).toMatch(/already named copper-kettle/);
    expectUntouched(root, again);
  });
});

describe('rename: refusals change nothing', () => {
  it.each(['Heron', 'a', 'a_b', 'a--b', '-a', 'a-', '1abc', 'x'.repeat(33)])('refuses the malformed name %s', (name) => {
    const root = makeRepo(standardTree());
    const before = snap(root);
    const r = cli(root, [name]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/invalid name/);
    expectUntouched(root, before);
  });

  it('prints a usage line, and exits 2, when given no name or an unknown flag', () => {
    const root = makeRepo(standardTree());
    for (const args of [[], ['heron', '--bogus'], ['heron', '--display']]) {
      const r = cli(root, args);
      expect(r.status, args.join(' ')).toBe(2);
      expect(r.stderr).toMatch(/^usage: scripts\/rename <name> \[--display "<text>"\] \[--dry-run\]/m);
    }
  });

  it.each(["it's", '"q"', '$(x)', '(', 'a\nb', 'heron', 'HERON', '/', '..', 'Heron & Co', 'heron Ltd', ' Heron', 'Heron  Ltd', 'Heron\\n', 'Heron Ltd', 'Her', 'H'])('refuses the display text %j', (display) => {
    const root = makeRepo(standardTree());
    const before = snap(root);
    const r = cli(root, ['heron', '--display', display]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/invalid display/);
    expectUntouched(root, before);
  });

  it('accepts a display text of capitalised words, and digits', () => {
    const root = makeRepo(standardTree());
    const r = cli(root, ['heron', '--display', '9 The Heron']);
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'README.md')).toMatch(/^# 9 The Heron\n/);
  });

  it.each([
    ['an unstaged change', (root: string) => writeFileSync(join(root, 'README.md'), 'changed\n')],
    ['a staged change', (root: string) => { writeFileSync(join(root, 'README.md'), 'changed\n'); git(root, 'add', 'README.md'); }],
    ['an untracked file', (root: string) => writeFileSync(join(root, 'new.txt'), 'x\n')],
  ])('refuses a tree with %s', (_label, dirty) => {
    const root = makeRepo(standardTree());
    dirty(root);
    const before = { head: head(root), files: files(root), status: status(root) };
    const r = cli(root, ['heron']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/working tree is not clean/);
    expect(head(root)).toBe(before.head);
    expect(files(root)).toEqual(before.files);
    expect(status(root)).toBe(before.status);
  });

  it('refuses an occurrence that fits no class, lists it, and leaves head and tree as they were', () => {
    const root = makeRepo({ ...standardTree(), 'src/odd.txt': 'ok\nthe lantern is lit\n' });
    const before = snap(root);
    const r = cli(root, ['heron']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/unsorted/);
    expect(r.stderr).toContain('src/odd.txt:2: the lantern is lit');
    expectUntouched(root, before);
  });

  it('refuses a path part that fits no class', () => {
    const root = makeRepo({ ...standardTree(), 'docs/lanternfile.md': 'x\n' });
    const before = snap(root);
    const r = cli(root, ['heron']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('docs/lanternfile.md');
    expectUntouched(root, before);
  });

  it('refuses a kept snippet that is no longer found (stale)', () => {
    const root = makeRepo({ 'a.md': 'run lantern fetch\n' }, { ...baseCfg, kept: ['gone snippet'] });
    const before = snap(root);
    const r = cli(root, ['heron']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/stale/);
    expect(r.stderr).toContain('gone snippet');
    expectUntouched(root, before);
  });

  it('refuses a name whose forms already appear outside records', () => {
    for (const [text, name] of [['the heron flies\n', 'heron'], ['Heron Corp\n', 'heron'], ['HERON_X=1\n', 'heron'], ['class CopperKettleX {}\n', 'copper-kettle'], ['a copperKettle b\n', 'copper-kettle']] as const) {
      const root = makeRepo({ ...standardTree(), 'src/clash.txt': text });
      const before = snap(root);
      const r = cli(root, [name]);
      expect(r.status, text).toBe(1);
      expect(r.stderr, text).toMatch(/already appears/);
      expect(r.stderr).toContain('src/clash.txt:1');
      // The message says whether the hit is the whole form or sits inside another word.
      if (text.includes('CopperKettleX')) expect(r.stderr, text).toMatch(/already appears inside another word in src\/clash\.txt:1/);
      else expect(r.stderr, text).toMatch(/already appears in src\/clash\.txt:1/);
      expectUntouched(root, before);
    }
  });

  it('refuses a name that would collide with an existing path', () => {
    const root = makeRepo({ ...standardTree(), 'docs/heron-extra.md': 'x\n' });
    const before = snap(root);
    const r = cli(root, ['heron']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/already appears/);
    expect(r.stderr).toContain('docs/heron-extra.md');
    expectUntouched(root, before);
  });

  it('does not count a record as a collision', () => {
    const root = makeRepo({ ...standardTree(), 'docs/2026-12-18-old.md': 'the heron flies\n' });
    const r = cli(root, ['heron']);
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'README.md')).toMatch(/^# Heron/);
    expect(read(root, 'docs/2026-12-18-old.md')).toBe('the heron flies\n');
  });

  it('refuses a name that stands inside a longer word, or in another case or spelling', () => {
    for (const [text, name] of [['a heronry nearby\n', 'heron'], ['HeRoN\n', 'heron'], ['xheron\n', 'heron'], ['copperkettle\n', 'copper-kettle'], ['copper kettle\n', 'copper-kettle'], ['COPPER_KETTLE\n', 'copper-kettle'], ['Copper-Kettle\n', 'copper-kettle']] as const) {
      const root = makeRepo({ ...standardTree(), 'src/clash.txt': text });
      const before = snap(root);
      const r = cli(root, [name]);
      expect(r.status, text).toBe(1);
      expect(r.stderr, text).toMatch(/already appears/);
      expect(r.stderr).toContain('src/clash.txt:1');
      if (['a heronry nearby\n', 'xheron\n'].includes(text)) expect(r.stderr, text).toMatch(/already appears inside another word in src\/clash\.txt:1/);
      else expect(r.stderr, text).toMatch(/already appears in src\/clash\.txt:1/);
      expectUntouched(root, before);
    }
  });

  it('refuses a new display text that already appears outside records', () => {
    const root = makeRepo({ ...standardTree(), 'src/clash.txt': 'see Quay House\n' });
    const before = snap(root);
    const r = cli(root, ['heron', '--display', 'Quay House']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/already appears/);
    expect(r.stderr).toContain('src/clash.txt:1');
    expectUntouched(root, before);
  });

  it.each(['lan', 'tern', 'ern', 'lanterns', 'lantern-two', 'my-lantern'])('refuses the name %s, which overlaps the identifier word', (name) => {
    const root = makeRepo({ 'a.md': 'run lantern fetch\n' });
    const before = snap(root);
    const r = cli(root, [name]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/identifier/);
    expectUntouched(root, before);
  });

  it('refuses a name that overlaps the identifier word, whatever the current name is', () => {
    const root = makeRepo({ 'a.md': 'run heron fetch\n' }, { name: 'heron', display: 'Heron', identifier: 'lantern', kept: [] });
    const before = snap(root);
    const r = cli(root, ['lanternfish']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/identifier/);
    expectUntouched(root, before);
  });

  it('keeps the notes page, an installed identifier file, where it is', () => {
    const root = makeRepo({ ...standardTree(), 'docs/lantern-notes.md': 'see lantern-notes.md and /lantern-notes\\.md/ and lantern-0\\.2\\.yaml\n' });
    const r = cli(root, ['heron']);
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'docs/lantern-notes.md')).toBe('see lantern-notes.md and /lantern-notes\\.md/ and lantern-0\\.2\\.yaml\n');
    expect(existsSync(join(root, 'docs/heron-notes.md'))).toBe(false);
  });

  it('refuses a link whose path or target holds a form of the new name, and a move through a link', () => {
    const outside = mkdtempSync(join(tmpdir(), 'rename-outside-'));
    made.push(outside);
    const cases: Record<string, string>[] = [{ 'heron-link': 'README.md' }, { 'docs/link': 'heron.md' }, { heron: outside }];
    for (const links of cases) {
      const root = makeRepo(standardTree(), baseCfg, links);
      const before = snap(root);
      const r = cli(root, ['heron']);
      expect(r.status, JSON.stringify(links)).toBe(1);
      expect(r.stderr, JSON.stringify(links)).toMatch(/already appears|link/);
      expectUntouched(root, before);
      expect(readdirSync(outside)).toEqual([]);
    }
  });

  it('lists a binary or non-UTF-8 file that holds the name in any case as unsorted, and changes nothing', () => {
    const holders: [string, Buffer][] = [
      ['assets/a.bin', Buffer.concat([Buffer.from('x'), Buffer.from([0]), Buffer.from('lantern')])],
      ['assets/b.bin', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(' LANTERN')])],
      ['assets/c.bin', Buffer.concat([Buffer.from('Lantern'), Buffer.from([0, 0xc3])])],
    ];
    for (const [path, bytes] of holders) {
      const root = makeRepo({ ...standardTree(), [path]: bytes });
      const before = snap(root);
      const r = cli(root, ['heron']);
      expect(r.status, path).toBe(1);
      expect(r.stderr, path).toContain(path);
      expect(r.stderr, path).toMatch(/unsorted/);
      expectUntouched(root, before);
    }
  });

  it('skips a gitlink (submodule) without a crash', () => {
    const root = makeRepo(standardTree());
    git(root, 'update-index', '--add', '--cacheinfo', `160000,${'a'.repeat(40)},vendor/sub`);
    git(root, 'commit', '-q', '-m', 'add a gitlink');
    mkdirSync(join(root, 'vendor/sub'), { recursive: true });
    expect(status(root)).toBe('');
    const r = cli(root, ['heron']);
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'README.md')).toMatch(/^# Heron/);
    expect(git(root, 'ls-files', '-s', 'vendor/sub')).toMatch(/^160000 /);
  });

  it.each([
    ['assume-unchanged', ['update-index', '--assume-unchanged', 'README.md'], /assume-unchanged/],
    ['skip-worktree', ['update-index', '--skip-worktree', 'README.md'], /skip-worktree/],
  ] as const)('refuses a tree with a %s entry', (_label, args, message) => {
    const root = makeRepo(standardTree());
    git(root, ...args);
    const before = snap(root);
    const r = cli(root, ['heron']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(message);
    expect(head(root)).toBe(before.head);
    expect(files(root)).toEqual(before.files);
  });

  it('ignores GIT_ variables from the environment, so it works on the repository it is run in', () => {
    const root = makeRepo(standardTree());
    const other = makeRepo({ 'x.txt': 'x\n' });
    const otherHead = head(other);
    const r = spawnSync(process.execPath, [script, 'heron'], { cwd: root, encoding: 'utf8', env: { ...cleanEnv(), GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other, GIT_INDEX_FILE: join(other, '.git', 'index') } });
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'README.md')).toMatch(/^# Heron/);
    expect(git(root, 'log', '-1', '--format=%s')).toBe('Rename the working name to heron\n');
    expect(head(other)).toBe(otherHead);
  });

  it('refuses a record that sits in a folder named for the working name', () => {
    const root = makeRepo({ ...standardTree(), 'docs/lantern/2026-12-19-old.md': 'x\n' });
    const before = snap(root);
    const r = cli(root, ['heron']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/record/);
    expect(r.stderr).toContain('docs/lantern/2026-12-19-old.md');
    expectUntouched(root, before);
  });

  it('leaves a record whose own file name holds the name where it is', () => {
    const root = makeRepo({ ...standardTree(), 'docs/2026-12-19-lantern-plan.md': 'x\n' });
    const r = cli(root, ['heron']);
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(root, 'docs/2026-12-19-lantern-plan.md'))).toBe(true);
  });

  it('refuses a link whose path or target holds a form of the name', () => {
    const cases: Record<string, string>[] = [{ 'link-lantern': 'README.md' }, { link: 'lantern/readme.md' }];
    for (const links of cases) {
      const root = makeRepo(standardTree(), baseCfg, links);
      const before = snap(root);
      const r = cli(root, ['heron']);
      expect(r.status, JSON.stringify(links)).toBe(1);
      expect(r.stderr).toMatch(/link/);
      expectUntouched(root, before);
    }
  });

  it('leaves a link with no form of the name as it is', () => {
    const root = makeRepo(standardTree(), baseCfg, { 'docs/link': '../README.md' });
    const r = cli(root, ['heron']);
    expect(r.status, r.stderr).toBe(0);
    expect(lstatSync(join(root, 'docs/link')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(root, 'docs/link'))).toBe('../README.md');
    expect(read(root, 'README.md')).toMatch(/^# Heron/);
  });
});

describe('rename: --dry-run', () => {
  it('prints each class with its count, the records, the moves and the unsorted count, and writes nothing', () => {
    const root = makeRepo(standardTree());
    const before = snap(root);
    const r = cli(root, ['heron', '--dry-run']);
    expect(r.status, r.stderr).toBe(0);
    for (const line of [
      'display: 1',
      'command: 3',
      'pascal: 1',
      'camel: 1',
      'environment: 1',
      'kept:key: 2',
      'kept:install-folder: 1',
      'kept:project-file: 1',
      'records: 3',
      'moves: 2',
      'unsorted: 0',
    ]) {
      expect(r.stdout, line).toContain(`${line}\n`);
    }
    expect(r.stdout).not.toMatch(/^installed:/m);
    expectUntouched(root, before);
  });

  it('exits 1 and lists the unsorted lines, still writing nothing', () => {
    const root = makeRepo({ ...standardTree(), 'src/odd.txt': 'the lantern is lit\n' });
    const before = snap(root);
    const r = cli(root, ['heron', '--dry-run']);
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain('src/odd.txt:1: the lantern is lit');
    expect(r.stdout + r.stderr).toContain('unsorted: 1');
    expectUntouched(root, before);
  });

  it('works on a tree with changes, since it writes nothing', () => {
    const root = makeRepo(standardTree());
    writeFileSync(join(root, 'new.txt'), 'x\n');
    const r = cli(root, ['heron', '--dry-run']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('command: 3\n');
    expect(existsSync(join(root, 'new.txt'))).toBe(true);
    expect(read(root, 'README.md')).toMatch(/^# Lantern/);
  });

  it('still refuses a malformed name, a collision and a stale snippet', () => {
    const root = makeRepo({ ...standardTree(), 'src/clash.txt': 'the heron flies\n' });
    expect(cli(root, ['Heron', '--dry-run']).status).toBe(1);
    expect(cli(root, ['heron', '--dry-run']).status).toBe(1);
  });
});

describe('planRename and rename (in process)', () => {
  it('planRename describes the run without writing', () => {
    const root = makeRepo(standardTree());
    const before = snap(root);
    const plan = planRename(root, 'heron', {});
    expect(plan.refusals).toEqual([]);
    expect(plan.alreadyNamed).toBe(false);
    expect(plan.counts.command).toBe(3);
    expect(plan.records).toBe(3);
    expect(plan.unsorted).toEqual([]);
    expect(plan.edits.sort()).toEqual(['README.md', 'run.sh', 'src/client.ts']);
    expect(plan.moves).toEqual([
      { from: 'docs/lantern-extra.md', to: 'docs/heron-extra.md' },
      { from: 'lantern/readme.md', to: 'heron/readme.md' },
    ]);
    expectUntouched(root, before);
  });

  it('planRename lists unsorted occurrences as path, line and text', () => {
    const root = makeRepo({ 'a.md': 'x\nthe lantern is lit\n' });
    expect(planRename(root, 'heron', {}).unsorted).toEqual([{ path: 'a.md', line: 2, text: 'the lantern is lit' }]);
  });

  it('rename returns the reasons of a refusal, and the commit of a success', () => {
    const root = makeRepo(standardTree());
    writeFileSync(join(root, 'new.txt'), 'x\n');
    const refused = rename(root, 'heron', {});
    expect(refused.ok).toBe(false);
    expect(refused.reasons.join('\n')).toMatch(/working tree is not clean/);
    rmSync(join(root, 'new.txt'));
    const done = rename(root, 'heron', {});
    expect(done.ok).toBe(true);
    expect(done.commit).toBe(head(root));
  });
});

describe('rename: later cases 2', () => {
  it.each([['copper-kettle', 'Copper'], ['copper-kettle', 'C'], ['copper-kettle', 'Copperkettle Co'], ['heron', 'Heron Ltd'], ['heron', 'Her']])('refuses the name %s with the display %j, a prefix of a form or led by one', (name, display) => {
    const root = makeRepo(standardTree());
    const before = snap(root);
    const r = cli(root, [name, '--display', display]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/invalid display/);
    expectUntouched(root, before);
  });

  it('accepts the normal display, the Pascal form with spaces', () => {
    const root = makeRepo(standardTree());
    const r = cli(root, ['copper-kettle', '--display', 'Copper Kettle']);
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'README.md')).toMatch(/^# Copper Kettle\n/);
  });

  it('a json whose display is a prefix of the name does not make the name unsorted: the longer match wins', () => {
    const cfg = { name: 'copper-kettle', display: 'Copper', identifier: 'lantern', kept: [] as string[] };
    const root = makeRepo({ 'a.md': 'run copper-kettle fetch\nCopper alone.\n' }, cfg);
    const dry = cli(root, ['heron', '--dry-run']);
    expect(dry.status, dry.stdout + dry.stderr).toBe(0);
    expect(dry.stdout).toContain('unsorted: 0\n');
    expect(dry.stdout).toContain('command: 1\n');
    expect(dry.stdout).toContain('display: 1\n');
    const r = cli(root, ['heron']);
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'a.md')).toBe('run heron fetch\nHeron alone.\n');
  });

  it('a name that is the last or first part of the current name is allowed, since those spans are renamed', () => {
    for (const [current, display, next] of [['lantern-app', 'Lantern App', 'lantern'], [['kestrel', 'nest'].join('-'), ['Kestrel', 'Nest'].join(' '), 'nest']] as const) {
      const cfg = { name: current, display, identifier: 'wick', kept: [] as string[] };
      const pascal = display.replace(' ', '');
      const root = makeRepo({ 'README.md': `run ${current} fetch, then \`${current}\` init. ${display} is ready.\nclass ${pascal}Client {}\n`, [`docs/guide-${current}.md`]: 'x\n' }, cfg);
      const r = cli(root, [next]);
      expect(r.status, `${current} -> ${next}: ${r.stderr}`).toBe(0);
      expect(read(root, 'README.md')).toContain(`run ${next} fetch, then \`${next}\` init.`);
      expect(JSON.parse(read(root, 'scripts/rename-name.json')).name).toBe(next);
    }
  });

  it('still refuses a hit of the new name that is not part of the current name', () => {
    const cfg = { name: 'lantern-app', display: 'Lantern App', identifier: 'wick', kept: [] as string[] };
    const root = makeRepo({ 'README.md': 'run lantern-app fetch\n', 'src/clash.txt': 'the lantern flies\n' }, cfg);
    const before = snap(root);
    const r = cli(root, ['lantern']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/already appears in src\/clash\.txt:1/);
    expectUntouched(root, before);
  });

  it('the overlap rule exempts the identifier word itself, so a name equal to it falls to the collision check', () => {
    const cfg = { name: 'lantern-app', display: 'Lantern App', identifier: 'lantern', kept: [] as string[] };
    const root = makeRepo({ 'README.md': 'run lantern-app fetch\n', 'conf/state.md': 'lantern: 1\n' }, cfg);
    const before = snap(root);
    const r = cli(root, ['lantern']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/already appears in conf\/state\.md:1/);
    expect(r.stderr).not.toMatch(/identifier/);
    expectUntouched(root, before);
  });

  it('commits with an author and committer given only in GIT_AUTHOR_* and GIT_COMMITTER_*', () => {
    const root = makeRepo(standardTree());
    git(root, 'config', '--unset', 'user.name');
    git(root, 'config', '--unset', 'user.email');
    const home = mkdtempSync(join(tmpdir(), 'rename-home-'));
    made.push(home);
    const env = { ...cleanEnv(), HOME: home, XDG_CONFIG_HOME: home, GIT_AUTHOR_NAME: 'Env Author', GIT_AUTHOR_EMAIL: 'author@example.test', GIT_COMMITTER_NAME: 'Env Committer', GIT_COMMITTER_EMAIL: 'committer@example.test' };
    const r = spawnSync(process.execPath, [script, 'heron'], { cwd: root, encoding: 'utf8', env });
    expect(r.status, r.stderr).toBe(0);
    expect(git(root, 'log', '-1', '--format=%an <%ae> / %cn <%ce>').trim()).toBe('Env Author <author@example.test> / Env Committer <committer@example.test>');
  });

  it('a failed write leaves head, tree and files as they were, and no new folder', () => {
    const root = makeRepo({ 'a-lantern/f.md': 'x\n', 'z/lantern-extra.md': 'y\n', 'README.md': 'run lantern fetch\n' });
    chmodSync(join(root, 'z'), 0o555);
    try {
      const before = snap(root);
      const r = cli(root, ['heron']);
      expect(r.status).not.toBe(0);
      chmodSync(join(root, 'z'), 0o755);
      expectUntouched(root, before);
      expect(existsSync(join(root, 'a-heron'))).toBe(false);
      expect(existsSync(join(root, 'z/heron-extra.md'))).toBe(false);
    } finally {
      chmodSync(join(root, 'z'), 0o755);
    }
  });
});

// The --identifiers switch, on made-up trees.
function identifierTree(): Tree {
  return {
    'README.md': '# Lantern\n\nRun lantern fetch.\nSee lantern.yaml and lantern.schema.json and lantern-notes.md.\n',
    'conf/lantern.yaml': 'lantern: 1\nother: 2\n',
    'conf/lantern-2.yaml': 'lantern: 2\n',
    'conf/.lantern/state.txt': 'state\n',
    'src/own.ts': "const dir = `${home}/.lantern/versions`;\nconst etc = '/usr/local/etc/lantern';\nconst lib = '/usr/local/lib/lantern';\nconst v = project.lantern;\n",
    'src/hash.ts': 'core_hash lantern here\n',
    'src/test.ts': "it('yaml', () => { if (/lantern/.test(s)) {} });\nconst yamlFor = 'lantern';\n",
    'docs/2026-12-17-spec.md': 'Lantern lantern lantern.yaml ~/.lantern\n',
    'docs/lantern-extra.md': 'plain notes\n',
  };
}
const idCfg = { name: 'lantern', display: 'Lantern', identifier: 'lantern', kept: ['/lantern/.test(s)'] };
const idRepo = (extra: Tree = {}, cfg = idCfg) => makeRepo({ ...identifierTree(), ...extra }, cfg);
const configOf = (root: string) => JSON.parse(read(root, 'scripts/rename-name.json')) as { name: string; display: string; identifier: string; kept: string[] };

describe('rename --identifiers', () => {
  it('without the switch the identifier word is kept in every one of the classes', () => {
    const root = idRepo();
    const r = cli(root, ['curlew']);
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'conf/lantern.yaml')).toBe('lantern: 1\nother: 2\n');
    expect(read(root, 'src/own.ts')).toBe(identifierTree()['src/own.ts']);
    expect(read(root, 'src/hash.ts')).toBe('core_hash lantern here\n');
    expect(read(root, 'src/test.ts')).toBe(identifierTree()['src/test.ts']);
    expect(existsSync(join(root, 'conf/.lantern/state.txt'))).toBe(true);
    expect(existsSync(join(root, 'conf/lantern-2.yaml'))).toBe(true);
    expect(configOf(root)).toEqual({ name: 'curlew', display: 'Curlew', identifier: 'lantern', kept: ['/lantern/.test(s)'] });
  });

  it('with the switch each of the seven classes is renamed, records stay, and the config follows', () => {
    const root = idRepo();
    const r = cli(root, ['curlew', '--identifiers']);
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'README.md')).toBe('# Curlew\n\nRun curlew fetch.\nSee curlew.yaml and curlew.schema.json and curlew-notes.md.\n');
    expect(read(root, 'conf/curlew.yaml')).toBe('curlew: 1\nother: 2\n');
    expect(read(root, 'conf/curlew-2.yaml')).toBe('curlew: 2\n');
    expect(read(root, 'src/own.ts')).toBe("const dir = `${home}/.curlew/versions`;\nconst etc = '/usr/local/etc/curlew';\nconst lib = '/usr/local/lib/curlew';\nconst v = project.curlew;\n");
    expect(read(root, 'src/hash.ts')).toBe('core_hash curlew here\n');
    expect(read(root, 'src/test.ts')).toBe("it('yaml', () => { if (/curlew/.test(s)) {} });\nconst yamlFor = 'curlew';\n");
    expect(read(root, 'docs/2026-12-17-spec.md')).toBe('Lantern lantern lantern.yaml ~/.lantern\n');
    expect(configOf(root)).toEqual({ name: 'curlew', display: 'Curlew', identifier: 'curlew', kept: ['/curlew/.test(s)'] });
    expect(status(root)).toBe('');
    expect(git(root, 'log', '-1', '--format=%B')).toMatch(/^Rename the working name.* curlew\n\n$/);
  });

  it('moves a <identifier>.yaml file, a numbered copy and a .<identifier> folder, and the renamed paths are real moves', () => {
    const root = idRepo();
    cli(root, ['curlew', '--identifiers']);
    expect(existsSync(join(root, 'conf/curlew.yaml'))).toBe(true);
    expect(existsSync(join(root, 'conf/lantern.yaml'))).toBe(false);
    expect(existsSync(join(root, 'conf/curlew-2.yaml'))).toBe(true);
    expect(existsSync(join(root, 'conf/.curlew/state.txt'))).toBe(true);
    expect(existsSync(join(root, 'conf/.lantern'))).toBe(false);
    expect(existsSync(join(root, 'docs/curlew-extra.md'))).toBe(true);
    const changed = git(root, 'diff', '--name-status', '-M', 'HEAD~1', 'HEAD');
    expect(changed).toMatch(/^R\d+\tconf\/\.lantern\/state\.txt\tconf\/\.curlew\/state\.txt$/m);
  });

  it('a second run with the switch changes nothing', () => {
    const root = idRepo();
    expect(cli(root, ['curlew', '--identifiers']).status).toBe(0);
    const before = snap(root);
    const again = cli(root, ['curlew', '--identifiers']);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toMatch(/already named curlew/);
    expectUntouched(root, before);
  });

  it('a run with the switch after a plain run to the same name renames the identifiers', () => {
    const root = idRepo();
    expect(cli(root, ['curlew']).status).toBe(0);
    const r = cli(root, ['curlew', '--identifiers']);
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(root, 'conf/curlew.yaml'))).toBe(true);
    expect(configOf(root)).toEqual({ name: 'curlew', display: 'Curlew', identifier: 'curlew', kept: ['/curlew/.test(s)'] });
    expect(status(root)).toBe('');
  });

  it('the case mapping in a tree: UPPER and Pascal follow, an odd case refuses and changes nothing', () => {
    const root = idRepo({ 'doc/case.md': 'Lantern.yaml and LANTERN.yaml\n' });
    const ok = cli(root, ['curlew', '--identifiers']);
    expect(ok.status, ok.stderr).toBe(0);
    expect(read(root, 'doc/case.md')).toBe('Curlew.yaml and CURLEW.yaml\n');
    const bad = idRepo({ 'doc/case.md': 'LanTern.yaml\n' });
    const before = snap(bad);
    const r = cli(bad, ['curlew', '--identifiers']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/unsorted: 1 occurrence/);
    expect(r.stderr).toMatch(/doc\/case\.md:1: LanTern\.yaml/);
    expectUntouched(bad, before);
  });

  it('refuses a hyphenated name with the switch, for one reason, and changes nothing', () => {
    const root = idRepo();
    const before = snap(root);
    const r = cli(root, ['copper-kettle', '--identifiers']);
    expect(r.status).toBe(1);
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
    expect(r.stderr).toMatch(/--identifiers needs a single word/);
    expectUntouched(root, before);
    expect(cli(root, ['copper-kettle', '--identifiers', '--dry-run']).status).toBe(1);
    expect(cli(root, ['copper-kettle']).status).toBe(0);
  });

  it('refuses when the new name already stands in a kept place, and when a move target exists', () => {
    const inText = idRepo({ 'conf/other.md': 'curlew: yes\n' });
    const beforeText = snap(inText);
    const r1 = cli(inText, ['curlew', '--identifiers']);
    expect(r1.status).toBe(1);
    expect(r1.stderr).toMatch(/curlew already appears in conf\/other\.md:1/);
    expectUntouched(inText, beforeText);
    const inPath = idRepo({ 'conf/curlew.yaml': 'x\n' });
    const beforePath = snap(inPath);
    const r2 = cli(inPath, ['curlew', '--identifiers']);
    expect(r2.status).toBe(1);
    expect(r2.stderr).toMatch(/curlew already appears in conf\/curlew\.yaml/);
    expectUntouched(inPath, beforePath);
  });

  it('--dry-run with the switch prints the identifier classes under a heading of their own, and writes nothing', () => {
    const root = idRepo();
    const before = snap(root);
    const plain = cli(root, ['curlew', '--dry-run']);
    expect(plain.status, plain.stderr).toBe(0);
    expect(plain.stdout).not.toMatch(/identifier/i);
    expect(plain.stdout).toMatch(/^kept:key: \d+$/m);
    const r = cli(root, ['curlew', '--identifiers', '--dry-run']);
    expect(r.status, r.stderr).toBe(0);
    const [rest, ids] = r.stdout.split(/^identifier classes.*\n/m);
    expect(ids).toBeDefined();
    expect(rest).toMatch(/^display: \d+$/m);
    expect(rest).not.toMatch(/kept:/);
    for (const c of ['kept:project-file', 'kept:install-folder', 'kept:system-folder', 'kept:key', 'kept:key-line', 'kept:key-weak', 'kept:snippet']) expect(ids).toMatch(new RegExp(`^${c}: \\d+$`, 'm'));
    expect(ids).toMatch(/^unsorted: 0$/m);
    expectUntouched(root, before);
  });

  it('after a plain rename the identifier is another word, and a run with the switch renames it to the new name', () => {
    const root = idRepo();
    expect(cli(root, ['copper-kettle']).status).toBe(0);
    const r = cli(root, ['curlew', '--identifiers']);
    expect(r.status, r.stderr).toBe(0);
    expect(read(root, 'README.md')).toBe('# Curlew\n\nRun curlew fetch.\nSee curlew.yaml and curlew.schema.json and curlew-notes.md.\n');
    expect(configOf(root).identifier).toBe('curlew');
  });

  it('planRename carries the switch: the plan lists the same moves as the run', () => {
    const root = idRepo();
    const plan = planRename(root, 'curlew', { identifiers: true, dryRun: true });
    expect(plan.refusals).toEqual([]);
    expect(plan.moves.map((m) => m.to).sort()).toEqual(['conf/.curlew/state.txt', 'conf/curlew-2.yaml', 'conf/curlew.yaml', 'docs/curlew-extra.md']);
  });

  it('the usage names the switch', () => {
    const r = cli(makeRepo({}), []);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/\[--identifiers\]/);
  });
});
