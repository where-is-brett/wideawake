// What only the installed command refuses or says: a data folder of another project, the reason of a list or an adapter
// that fails, and a list whose id is not its adapter's folder. Real processes in made-up folders, as in
// project-folder.test.ts; the only deploy tool is a made-up script.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exampleDisplayV2 } from '../format/example-display-v2.ts';
import { exampleDisplay } from '../format/example-display.ts';
import { prepareDisplayWrite } from '../format/store-sql.ts';
import { fixedReason, runPush } from './push.ts';

const root = join(import.meta.dirname, '..');
const BIN = join(root, 'package', 'bin.ts');
const OWN = join(root, 'mac', 'wideawake.ts');
const NOW = '2026-12-09T10:00:00.000Z';
const TARGET = ['--database', 'some-store', '--config', 'no-such/wrangler.toml'];
const OWNER = 'project-folder.json';

const made: string[] = [];
const temp = (tag: string): string => {
  const d = realpathSync.native(mkdtempSync(join(tmpdir(), `installed-${tag}-`)));
  made.push(d);
  return d;
};
afterAll(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

const listOf = (id: string) => ({ ...exampleDisplay, project: { ...exampleDisplay.project, id }, heavy: undefined });
const giving = (list: unknown): string => `({ display: ${JSON.stringify(list)} })`;

// An adapter whose build is the text given, and an answers command that only says it ran.
function adapter(dir: string, name: string, build = giving(listOf(name))): void {
  const at = join(dir, 'adapters', name);
  mkdirSync(join(at, 'answers'), { recursive: true });
  writeFileSync(join(at, 'index.ts'), `export const timeZone = 'UTC';\nexport const defaultRepo = '/made-up/repo';\nexport const build = () => ${build};\n`);
  writeFileSync(join(at, 'answers', 'wideawake-answers.ts'), "export const answersCommand = async (_args, io) => { io.out('ran\\n'); return 0; };\n");
}

function project(name = 'alpha', build?: string, dir = temp('project')): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{ "private": true, "type": "module" }\n');
  adapter(dir, name, build);
  const bin = join(dir, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'wrangler'), `#!/bin/sh\necho ran > '${join(dir, 'tool-ran')}'\n`);
  chmodSync(join(bin, 'wrangler'), 0o755);
  return dir;
}

function run(cwd: string, home: string, args: string[], set: Record<string, string> = {}, script = BIN) {
  const env = { PATH: process.env['PATH'] ?? '', HOME: home, TMPDIR: temp('tmp'), WRANGLER_SEND_METRICS: 'false', ...set };
  const r = spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8', timeout: 60_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

// Every file and link below a folder with what it holds, so that nothing written, changed or taken away goes unseen.
const held = (dir: string): Record<string, string> =>
  Object.fromEntries((readdirSync(dir, { recursive: true }) as string[]).sort().map((f) => {
    const st = lstatSync(join(dir, f));
    return [f, st.isSymbolicLink() ? `-> ${readlinkSync(join(dir, f))}` : st.isFile() ? readFileSync(join(dir, f), 'utf8') : 'folder'];
  }));

// The options that name the project alpha through a machine list, written in the folder given.
function listIn(at: string): string[] {
  const list = join(at, 'machine.list');
  writeFileSync(list, ['format=1', 'user=someone', `rules_page=${join(at, 'rules.md')}`, `managed_settings=${join(at, 'managed.json')}`, `project.alpha.repo=${join(at, 'repo')}`, `project.alpha.spool=${join(at, 'base')}`, ''].join('\n'), { mode: 0o600 });
  return ['--list', list, '--project', 'alpha'];
}

const BUILD = ['build', '--now', NOW];
const built = { code: 0, out: expect.stringMatching(/^display\.json sha256 [0-9a-f]{64}\n$/) as string, err: '' };
const spoolIn = (home: string, name = 'alpha'): string => join(home, 'wideawake', name, 'spool');
const ownerOf = (spool: string): unknown => JSON.parse(readFileSync(join(spool, OWNER), 'utf8'));
const taken = (spool: string, other: string) => ({
  code: 2, out: '',
  err: `wideawake: the data folder ${spool} belongs to the project in ${other}; give this project's adapter folder another name, or, if that project was moved here, remove ${join(spool, OWNER)}\n`,
});
const unread = (spool: string) => ({
  code: 2, out: '',
  err: `wideawake: ${join(spool, OWNER)} does not say whose data folder this is; if no other project uses the folder, remove that file\n`,
});
const USING: [string, string[]][] = [
  ['build', BUILD],
  ['push --build', ['push', '--build', ...TARGET]],
  ['allowance', ['allowance', '5']],
  ['chat', ['chat']],
  ['chat reply', ['chat', 'reply', 'B1', 'some text']],
  ['chat settle', ['chat', 'settle', 'B1']],
  ['lead', ['lead', 'someone']],
  ['selftest check', ['selftest', 'check']],
  ['answers', ['answers']],
  ['heavy', ['heavy']],
  ['answer-key', ['answer-key']],
];

describe('a data folder belongs to one project folder', () => {
  it('the first use writes the project folder down, and the same folder goes on', () => {
    const [dir, home] = [project(), temp('home')];
    expect(run(dir, home, BUILD)).toEqual(built);
    expect(ownerOf(spoolIn(home))).toEqual({ folder: dir });
    expect(lstatSync(join(spoolIn(home), OWNER)).mode & 0o777).toBe(0o600);
    expect(run(dir, home, BUILD)).toEqual(built);
    expect(readdirSync(spoolIn(home)).sort()).toEqual(['display.json', 'news.json', OWNER].sort());
  });

  it.each(USING)('%s from another folder with an adapter of that name stops, and changes nothing', (_name, args) => {
    const [first, second, home] = [project(), project(), temp('home')];
    expect(run(first, home, BUILD)).toEqual(built);
    const before = held(home);
    expect(run(second, home, args)).toEqual(taken(spoolIn(home), first));
    expect(held(home)).toEqual(before);
    expect(existsSync(join(second, 'tool-ran'))).toBe(false);
  });

  it.each<[string, (file: string, dir: string) => void]>([
    ['empty', (file) => writeFileSync(file, '')],
    ['not JSON', (file) => writeFileSync(file, 'alpha')],
    ['null', (file) => writeFileSync(file, 'null')],
    ['without a folder', (file) => writeFileSync(file, '{}')],
    ['with a folder that is no path', (file, dir) => writeFileSync(file, JSON.stringify({ folder: [dir] }))],
    ['with a relative folder', (file) => writeFileSync(file, '{"folder":"alpha"}')],
    ['too long', (file, dir) => writeFileSync(file, JSON.stringify({ folder: dir }) + ' '.repeat(70_000))],
    ['not to be opened', (file, dir) => writeFileSync(file, JSON.stringify({ folder: dir }), { mode: 0 })],
    ['a link that leads nowhere', (file) => symlinkSync('nowhere', file)],
    ['a link to a good one', (file, dir) => {
      writeFileSync(join(dir, 'good.json'), JSON.stringify({ folder: dir }));
      symlinkSync(join(dir, 'good.json'), file);
    }],
    ['a folder', (file) => mkdirSync(file)],
  ])('an owner file that is there but %s is a refusal, never a first use', (_what, make) => {
    const [dir, home] = [project(), temp('home')];
    const spool = spoolIn(home);
    mkdirSync(spool, { recursive: true });
    make(join(spool, OWNER), dir);
    const names = readdirSync(spool);
    expect(run(dir, home, BUILD)).toEqual(unread(spool));
    expect(readdirSync(spool)).toEqual(names);
  });

  it('says the other folder with its control characters written out', () => {
    const [dir, home] = [project(), temp('home')];
    const spool = spoolIn(home);
    mkdirSync(spool, { recursive: true });
    writeFileSync(join(spool, OWNER), JSON.stringify({ folder: '/made\u001b[2J\nup' }));
    expect(run(dir, home, BUILD)).toEqual(taken(spool, '/made\\u{1b}[2J\\u{a}up'));
  });

  it('a worktree uses the data folder of its checkout, also when the project is a folder inside it', () => {
    const top = temp('checkout');
    const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 't');
    git('config', 'user.email', 't@example.invalid');
    project('alpha', undefined, join(top, 'dash'));
    git('add', '--', 'dash');
    git('commit', '-q', '-m', 'first');
    const tree = join(temp('worktrees'), 'one');
    git('worktree', 'add', '-q', '-b', 'piece/one', tree);
    const home = temp('home');
    // The worktree comes first: what is written down is still the checkout.
    expect(run(join(tree, 'dash'), home, BUILD)).toEqual(built);
    expect(ownerOf(spoolIn(home))).toEqual({ folder: join(top, 'dash') });
    expect(run(join(top, 'dash'), home, BUILD)).toEqual(built);
    // Another project of the same repository is another folder.
    project('alpha', undefined, join(top, 'other'));
    expect(run(join(top, 'other'), home, BUILD)).toEqual(taken(spoolIn(home), join(top, 'dash')));
  });

  it.each([['', 'dash', false], [' whose path git writes in quotes', 'da#s"h', false], [' with settings of its own for each worktree', 'dash', true]])('a worktree of a submodule%s uses the data folder of the submodule', (_what, name, own) => {
    const [top, home] = [temp('submodule'), temp('home')];
    const git = (cwd: string, ...args: string[]) => execFileSync('/usr/bin/git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const dash = project('alpha', undefined, join(top, name));
    // As git lays a submodule out: its repository below the outer one's, which names the folder it is checked out in.
    mkdirSync(join(top, '.git', 'modules'), { recursive: true });
    git(dash, 'init', '-q', '-b', 'main', '--separate-git-dir', join(top, '.git', 'modules', 'dash'));
    if (own) git(dash, 'config', 'extensions.worktreeConfig', 'true');
    git(dash, 'config', ...(own ? ['--worktree'] : []), 'core.worktree', `../../../${name}`);
    git(dash, 'config', 'user.name', 't');
    git(dash, 'config', 'user.email', 't@example.invalid');
    git(dash, 'add', '--', 'package.json', 'adapters');
    git(dash, 'commit', '-q', '-m', 'first');
    const tree = join(temp('worktrees'), 'one');
    git(dash, 'worktree', 'add', '-q', '-b', 'piece/one', tree);
    expect(run(tree, home, BUILD)).toEqual(built);
    expect(ownerOf(spoolIn(home))).toEqual({ folder: dash });
    expect(run(dash, home, BUILD)).toEqual(built);
  });

  // Code run before the command, which puts another link call in the place of the system's.
  const linking = (body: string): Record<string, string> => {
    const file = join(temp('before'), 'before.mjs');
    writeFileSync(file, `import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst link = fs.linkSync;\nconst fails = () => { throw Object.assign(new Error('no links here'), { code: 'ENOTSUP' }); };\nfs.linkSync = (from, to) => { ${body} };\nsyncBuiltinESMExports();\n`);
    return { NODE_OPTIONS: `--import=${file}` };
  };
  const OTHER = `fs.writeFileSync(to, '{"folder":"/made-up/other"}');`;

  it('works on a disk that has no hard links', () => {
    const [first, second, home] = [project(), project(), temp('home')];
    expect(run(first, home, BUILD, linking('fails();'))).toEqual(built);
    expect(ownerOf(spoolIn(home))).toEqual({ folder: first });
    expect(lstatSync(join(spoolIn(home), OWNER)).mode & 0o777).toBe(0o600);
    expect(readdirSync(spoolIn(home)).sort()).toEqual(['display.json', 'news.json', OWNER].sort());
    expect(run(second, home, BUILD, linking('fails();'))).toEqual(taken(spoolIn(home), first));
  });

  it.each([['with', 'link(from, to);'], ['without', 'fails();']])('of two first uses at once the later one stops, %s hard links', (_with, then) => {
    const [dir, home] = [project(), temp('home')];
    expect(run(dir, home, BUILD, linking(OTHER + then))).toEqual(taken(spoolIn(home), '/made-up/other'));
    expect(readdirSync(spoolIn(home))).toEqual([OWNER]);
  });

  it('a full disk leaves no empty owner file behind', () => {
    const [dir, home] = [project(), temp('home')];
    const full = `const write = fs.writeFileSync; fs.writeFileSync = (at, text, how) => { write(at, '', how); throw Object.assign(new Error('full'), { code: 'ENOSPC' }); }; syncBuiltinESMExports(); fails();`;
    expect(run(dir, home, BUILD, linking(full))).toEqual({ code: 2, out: '', err: `wideawake: cannot write ${join(spoolIn(home), OWNER)}: ENOSPC\n` });
    expect(readdirSync(spoolIn(home))).toEqual([]);
    expect(run(dir, home, BUILD)).toEqual(built);
  });

  it('a data folder that cannot be written is one line, not a stack', () => {
    const [dir, home] = [project(), temp('home')];
    const spool = spoolIn(home);
    mkdirSync(spool, { recursive: true });
    chmodSync(spool, 0o500);
    try {
      expect(run(dir, home, BUILD)).toEqual({ code: 2, out: '', err: `wideawake: cannot write ${join(spool, OWNER)}: EACCES\n` });
      expect(readdirSync(spool)).toEqual([]);
    } finally {
      chmodSync(spool, 0o700);
    }
  });

  it.each<[string, (home: string) => void]>([
    ['is a file', (home) => writeFileSync(join(home, 'wideawake'), '')],
    ['is a folder nobody may write in', (home) => mkdirSync(join(home, 'wideawake'), { mode: 0o500 })],
  ])('a data folder that cannot be made, since the one above it %s, is one line', (_what, make) => {
    const home = temp('home');
    make(home);
    const r = run(project(), home, BUILD);
    expect(r).toMatchObject({ code: 2, out: '' });
    expect(r.err).toMatch(new RegExp(`^wideawake: cannot write ${spoolIn(home)}: (EACCES|ENOTDIR|EEXIST)\n$`));
  });

  it.each([
    ['build', BUILD, 'news.json'], ['allowance', ['allowance', '5'], 'allowance.json'], ['lead', ['lead', 'someone'], 'lead'],
    ['chat reply', ['chat', 'reply', 'b1', 'some text'], 'outbox'], ['chat settle', ['chat', 'settle', 'b1'], 'outbox'],
  ])('%s says in one line that the data folder can no longer be written', (_name, args, file) => {
    const [dir, home] = [project(), temp('home')];
    expect(run(dir, home, BUILD)).toEqual(built);
    const before = held(home);
    chmodSync(spoolIn(home), 0o500);
    try {
      expect(run(dir, home, args)).toEqual({ code: 2, out: '', err: `wideawake: cannot write ${join(spoolIn(home), file)}: EACCES\n` });
      expect(held(home)).toEqual(before);
    } finally {
      chmodSync(spoolIn(home), 0o700);
    }
  });

  it('chat says it too, when it cannot note which messages it has shown', () => {
    const [dir, home] = [project(), temp('home')];
    expect(run(dir, home, BUILD)).toEqual(built);
    const message = { id: '11111111-1111-4111-8111-111111111111', item: 'b1', text: 'made up', at: '2026-12-09T10:00:00Z' };
    writeFileSync(join(spoolIn(home), 'inbox.json'), JSON.stringify({ messages: [message] }));
    chmodSync(spoolIn(home), 0o500);
    try {
      expect(run(dir, home, ['chat'])).toEqual({ code: 2, out: '', err: `wideawake: cannot write ${join(spoolIn(home), 'outbox')}: EACCES\n` });
    } finally {
      chmodSync(spoolIn(home), 0o700);
    }
  });

  it('holds for WIDEAWAKE_SPOOL and for the folder of a machine list', () => {
    const [first, second, home, at] = [project(), project(), temp('home'), temp('list')];
    const set = { WIDEAWAKE_SPOOL: join(at, 'set') };
    expect(run(first, home, BUILD, set)).toEqual(built);
    expect(run(second, home, BUILD, set)).toEqual(taken(join(at, 'set'), first));
    const listed = [...listIn(at), ...BUILD];
    expect(run(first, home, listed)).toEqual(built);
    expect(run(second, home, listed)).toEqual(taken(join(at, 'base', 'spool'), first));
  });

  it("this repository's own command writes no owner and asks for none", () => {
    const [first, second, home] = [project(), project(), temp('home')];
    const own = (dir: string) => run(dir, home, BUILD, { WIDEAWAKE_ADAPTERS: join(dir, 'adapters') }, OWN);
    expect(own(first)).toEqual(built);
    expect(own(second)).toEqual(built);
    expect(readdirSync(spoolIn(home)).sort()).toEqual(['display.json', 'news.json']);
  });
});

describe('an adapter that stops while it is loaded', () => {
  const broken = (text: string): string => {
    const dir = project();
    writeFileSync(join(dir, 'adapters', 'alpha', 'index.ts'), text);
    return dir;
  };
  const line = (dir: string, kind: string, says: string) => ({
    code: 2, out: '', err: `wideawake: cannot load ${join(dir, 'adapters', 'alpha', 'index.ts')}: ${kind}\n${says}`,
  });

  it.each(USING)('%s says so in one line with what the error says, and writes nothing', (_name, args) => {
    const [dir, home] = [broken("throw new RangeError('no\\nsuch \\u001b[2Jthing');\n"), temp('home')];
    expect(run(dir, home, args)).toEqual(line(dir, 'RangeError', '  | no\n  | such \\u{1b}[2Jthing\n'));
    expect(readdirSync(home)).toEqual([]);
  });

  it('answers says it also when its own file imports the adapter', () => {
    const [dir, home] = [broken("throw new RangeError('made up');\n"), temp('home')];
    const file = join(dir, 'adapters', 'alpha', 'answers', 'wideawake-answers.ts');
    writeFileSync(file, `import '../index.ts';\n${readFileSync(file, 'utf8')}`);
    expect(run(dir, home, ['answers'])).toEqual(line(dir, 'RangeError', '  | made up\n'));
  });

  it('says it also for a part that is missing and for a value that is no error', () => {
    const none = broken("export const timeZone = 'UTC';\n");
    expect(run(none, temp('home'), BUILD)).toEqual(line(none, 'Error', '  | adapter alpha has no build\n'));
    const odd = broken('throw null;\n');
    expect(run(odd, temp('home'), BUILD)).toEqual(line(odd, 'unknown', ''));
  });

  it('a value that is no error in the answers file adds no line of Node to the one line', () => {
    const [dir, home] = [project(), temp('home')];
    writeFileSync(join(dir, 'adapters', 'alpha', 'answers', 'wideawake-answers.ts'), 'throw null;\n');
    expect(run(dir, home, ['answers'])).toEqual({ code: 2, out: '', err: 'no answers command for this project\n' });
  });

  it("this repository's own command stops as before", () => {
    const dir = broken("throw new RangeError('made up');\n");
    const r = run(dir, temp('home'), BUILD, { WIDEAWAKE_ADAPTERS: join(dir, 'adapters') }, OWN);
    expect(r.code).toBe(1);
    expect(r.err).toContain('RangeError: made up\n    at ');
    expect(r.err).not.toContain('cannot load');
  });
});

describe("the reason, on the Mac's own screen", () => {
  const THROWS = "{ throw new TypeError('no such file\\nof \\u001b[31mmine'); }";
  const KIND = "could not read the project's records: TypeError\n";
  const REASON = `${KIND}  | no such file\n  | of \\u{1b}[31mmine\n`;

  it.each([['build', BUILD], ['push --build', ['push', '--build', ...TARGET]]])("%s shows what an adapter's error says", (_name, args) => {
    const [dir, home] = [project('alpha', THROWS), temp('home')];
    expect(run(dir, home, args)).toEqual({ code: 1, out: '', err: REASON });
    expect(existsSync(join(dir, 'tool-ran'))).toBe(false);
    // Nothing of it is kept.
    expect(readdirSync(spoolIn(home))).toEqual([OWNER]);
  });

  it('a long reason is cut, and an error without words, or that is no error, adds no line', () => {
    const home = temp('home');
    const long = run(project('long', "{ throw new Error('word '.repeat(5000)); }"), home, BUILD);
    expect(long.err.length).toBeLessThan(2_200);
    expect(long.err).toMatch(/ …\n$/);
    expect(run(project('none', "{ throw new Error(''); }"), home, BUILD).err).toBe("could not read the project's records: Error\n");
    expect(run(project('odd', '{ throw null; }'), home, BUILD)).toEqual({ code: 1, out: '', err: "could not read the project's records: unknown\n" });
  });

  it("an error's kind stays on its line, with its control characters written out", () => {
    const dir = project('alpha', "{ throw Object.assign(new Error('why'), { name: 'Odd\\u001b[2J\\nkind' }); }");
    expect(run(dir, temp('home'), BUILD)).toEqual({ code: 1, out: '', err: "could not read the project's records: Odd\\u{1b}[2J\\u{a}kind\n  | why\n" });
  });

  it("this repository's own command, whose lines a log may keep, shows the kind only", () => {
    const [dir, home] = [project('alpha', THROWS), temp('home')];
    expect(run(dir, home, BUILD, { WIDEAWAKE_ADAPTERS: join(dir, 'adapters') }, OWN)).toEqual({ code: 1, out: '', err: KIND });
  });

  const wrong = () => {
    const list = structuredClone(listOf('alpha'));
    list.items[0]!.group = 'no-such-area';
    return list;
  };
  it('push says what is wrong with a refused list, built or from a file', async () => {
    const [dir, home] = [project('alpha', giving(wrong())), temp('home')];
    const refused = { code: 1, out: 'refused: status 422\nrefused: items[0].group: refers to no group\n', err: '' };
    expect(run(dir, home, ['push', '--build', ...TARGET])).toEqual(refused);
    const file = join(dir, 'list.json');
    writeFileSync(file, JSON.stringify(wrong()));
    const { sha256Hex } = await import('../format/hash.ts');
    const hash = await sha256Hex(readFileSync(file));
    expect(run(dir, home, ['push', '--file', file, '--sha256', hash, ...TARGET])).toEqual(refused);
    // This repository's own command goes on saying the status only.
    const set = { WIDEAWAKE_ADAPTERS: join(dir, 'adapters') };
    expect(run(dir, home, ['push', '--file', file, '--sha256', hash, ...TARGET], set, OWN)).toEqual({ ...refused, out: 'refused: status 422\n' });
    expect(existsSync(join(dir, 'tool-ran'))).toBe(false);
  });

  it('an address in the list is named by its place alone', () => {
    const list = structuredClone(listOf('alpha'));
    list.items[0]!.fields[0]!.text = 'Ask someone@example.invalid';
    const r = run(project('alpha', giving(list)), temp('home'), ['push', '--build', ...TARGET]);
    expect(r).toEqual({ code: 1, out: 'refused: status 422\nrefused: items[0].fields[0].text email\n', err: '' });
  });

  it('an unexpected key is told by the place it is in, not by its name', () => {
    expect(fixedReason('madeUpName: unexpected key')).toBe('display: unexpected key');
    expect(fixedReason('items[0].madeUpName: unexpected key')).toBe('items[0]: unexpected key');
    expect(fixedReason('items[0]: unexpected key')).toBe('items[0]: unexpected key');
    expect(fixedReason('items[0].group: refers to no group')).toBe('items[0].group: refers to no group');
  });

  // Each place of a whole list, one after the other, holds made-up words: as a text, a key and an entry.
  const [id, group] = [exampleDisplayV2.project.id, exampleDisplayV2.groups[0]!.id];
  const WHOLE = {
    ...exampleDisplayV2,
    plan: { now: { id: 'p1', title: 'One', done: 1, total: 3 }, next: [{ id: 'p2', title: 'Two' }], later: ['Three'] },
    reworked: [{ id: 'old-one', group, text: 'An older question', day: '2026-12-01', replaces: null, replacedBy: null }],
    heavy: [{ key: 'a'.repeat(64), project: id, action: 'pick-option', group, params: { option: 'one' }, title: 'Pick one', text: ['Pick option one.'] }],
  };
  it.each<[string, unknown]>([['of format 1', exampleDisplay], ['of format 2 with every part', WHOLE]])('no reason holds a word of a list %s', async (_name, whole1) => {
    expect(await prepareDisplayWrite(JSON.stringify(whole1), NOW)).toMatchObject({ ok: true });
    const WORD = 'Zebrafinch';
    const places: (string | number)[][] = [];
    const walk = (v: unknown, at: (string | number)[]): void => {
      places.push(at);
      if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...at, i]));
      else if (typeof v === 'object' && v !== null) for (const k of Object.keys(v)) walk((v as Record<string, unknown>)[k], [...at, k]);
    };
    walk(whole1, []);
    let refusals = 0;
    for (const at of places) {
      for (const change of [() => `${WORD} words`, () => ({ [WORD]: 1 }), () => [WORD], (v: unknown) => (typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...v, [WORD]: WORD } : { [`${WORD} -`]: v })]) {
        const whole: { list: unknown } = { list: structuredClone(whole1) };
        const path = ['list', ...at];
        const last = path.pop()!;
        const parent = path.reduce<unknown>((v, k) => (v as Record<string | number, unknown>)[k], whole) as Record<string | number, unknown>;
        parent[last] = change(parent[last]);
        const r = await prepareDisplayWrite(JSON.stringify(whole.list), NOW);
        if (r.ok) continue;
        refusals += 1;
        expect(fixedReason(r.error), at.join('.')).not.toContain(WORD);
      }
    }
    expect(refusals).toBeGreaterThan(places.length);
  });
});

describe("the list's id and the adapter's folder", () => {
  const line = `wideawake: the list's project id is "other" and its adapter's folder is adapters/alpha; give both the same name\n`;

  it.each([['build', BUILD], ['push --build', ['push', '--build', ...TARGET]]])('%s refuses a list with another id, and names both', (_name, args) => {
    const [dir, home] = [project('alpha', giving(listOf('other'))), temp('home')];
    expect(run(dir, home, args)).toEqual({ code: 1, out: '', err: line });
    expect(readdirSync(spoolIn(home))).toEqual([OWNER]);
    expect(existsSync(join(dir, 'tool-ran'))).toBe(false);
  });

  it('push --file refuses a file of another project than the one named, and without a name sends it', async () => {
    const [dir, home, at] = [project(), temp('home'), temp('list')];
    const { sha256Hex } = await import('../format/hash.ts');
    const push = async (id: string) => {
      const file = join(at, `${id}.json`);
      writeFileSync(file, JSON.stringify(listOf(id)));
      return ['push', '--file', file, '--sha256', await sha256Hex(readFileSync(file)), ...TARGET];
    };
    const ran = () => existsSync(join(dir, 'tool-ran'));
    const other = await push('other');
    expect(run(dir, home, [...listIn(at), ...other])).toEqual({
      code: 1, out: '', err: `wideawake: the file's project id is "other" and the project named is "alpha"; nothing was pushed\n`,
    });
    expect(ran()).toBe(false);
    run(dir, home, [...listIn(at), ...(await push('alpha'))]);
    expect(ran()).toBe(true);
    rmSync(join(dir, 'tool-ran'));
    run(dir, home, other);
    expect(ran()).toBe(true);
    // This repository's own command goes on sending what it is given. Its deploy tool is a real one, so it is not started here.
    let sent = 0;
    const io = { database: 'some-store', config: 'no-such/wrangler.toml', out: () => {}, err: () => {}, run: () => { sent += 1; return { status: 1, stdout: '', stderr: 'made up' }; } };
    await runPush({ kind: 'file', path: other[2]!, sha256: other[4]!, project: 'alpha' }, io);
    expect(sent).toBe(1);
  });

  it("this repository's own command takes it as before", () => {
    const [dir, home] = [project('alpha', giving(listOf('other'))), temp('home')];
    expect(run(dir, home, BUILD, { WIDEAWAKE_ADAPTERS: join(dir, 'adapters') }, OWN)).toEqual(built);
  });
});

describe("an adapter's notes, on the Mac's own screen", () => {
  const noting = (notes: unknown): string => project('alpha', `({ display: ${JSON.stringify(listOf('alpha'))}, notes: ${JSON.stringify(notes)} })`);
  const lines = (count: number): string[] => Array.from({ length: count }, (_, i) => `note ${i + 1}`);
  const pushed = expect.stringMatching(/^pushed 8 items, sha256 [0-9a-f]{64}\n$/) as string;
  const PUSH = ['push', '--build', ...TARGET];

  it('build prints them on stderr, and on stdout the sha256 line alone', () => {
    const dir = noting(['a.md T1: left out: made up', 'b.md T2: left out: made up']);
    expect(run(dir, temp('home'), BUILD)).toEqual({ ...built, err: 'a.md T1: left out: made up\nb.md T2: left out: made up\n' });
  });

  it('push --build prints them on stderr after it has pushed', () => {
    const dir = noting(['a.md T1: left out: made up']);
    expect(run(dir, temp('home'), PUSH)).toEqual({ code: 0, out: pushed, err: 'a.md T1: left out: made up\n' });
  });

  it.each<[string, string[], number]>([['build', BUILD, 21], ['push --build', PUSH, 25]])('%s prints twenty of them, and says how many there are in all', (_name, args, count) => {
    const r = run(noting(lines(count)), temp('home'), args);
    expect(r.code).toBe(0);
    expect(r.err).toBe(`${lines(20).join('\n')}\n20 of ${count} shown\n`);
  });

  it('twenty are printed with no count after them', () => {
    expect(run(noting(lines(20)), temp('home'), BUILD).err).toBe(`${lines(20).join('\n')}\n`);
  });

  it('each stays on its line, with its control characters written out', () => {
    const r = run(noting([`one${String.fromCharCode(0x1b)}[2J\nstill one`]), temp('home'), BUILD);
    expect(r).toEqual({ ...built, err: 'one\\u{1b}[2J\\u{a}still one\n' });
  });

  it('notes that are no list print nothing', () => {
    expect(run(noting('one line'), temp('home'), BUILD)).toEqual(built);
  });

  it("this repository's own command, whose lines a log may keep, prints none", () => {
    const dir = noting(['a.md T1: left out: made up']);
    expect(run(dir, temp('home'), BUILD, { WIDEAWAKE_ADAPTERS: join(dir, 'adapters') }, OWN)).toEqual(built);
  });

  // An adapter whose build runs the code given, then answers with the list and `notes`.
  const making = (code: string): string => project('alpha', `{ ${code} return { display: ${JSON.stringify(listOf('alpha'))}, notes }; }`);

  it('a text is cut at 2000 characters', () => {
    expect(run(noting(['x'.repeat(5000)]), temp('home'), BUILD)).toEqual({ ...built, err: `${'x'.repeat(2000)} …\n` });
  });

  it('of more than 1000 entries only the first 1000 are looked at, and the total is not claimed', () => {
    expect(run(noting(lines(1005)), temp('home'), BUILD)).toEqual({ ...built, err: `${lines(20).join('\n')}\n20 of more than 1000 shown\n` });
  });

  it.each<[string, string, string]>([
    ['one text among them', "const notes = new Array(4e9); notes[0] = 'first'; notes[5000] = 'late';", 'first\n1 of more than 1 shown\n'],
    ['none', 'const notes = new Array(4e9);', ''],
  ])('a list of a huge length with %s is not walked to its end', (_name, code, err) => {
    expect(run(making(code), temp('home'), BUILD)).toEqual({ ...built, err });
  });

  it("a list's own filter, map and slice are not called", () => {
    const code = "const notes = ['first']; notes.filter = notes.map = notes.slice = () => ['other'];";
    expect(run(making(code), temp('home'), BUILD)).toEqual({ ...built, err: 'first\n' });
  });

  it('notes that throw when they are read count as none', () => {
    const dir = project('alpha', `({ display: ${JSON.stringify(listOf('alpha'))}, get notes() { throw new Error('made up'); } })`);
    expect(run(dir, temp('home'), BUILD)).toEqual(built);
  });

  it.each<[string, string]>([
    ['in the place of the list', "const notes = Promise.reject(new Error('made up'));"],
    ['as an entry of it', "const notes = [Promise.reject(new Error('made up'))];"],
  ])('a promise that rejects, %s, ends nothing', (_name, code) => {
    const dir = making(code);
    expect(run(dir, temp('home'), BUILD)).toEqual(built);
    expect(run(dir, temp('home'), BUILD, { WIDEAWAKE_ADAPTERS: join(dir, 'adapters') }, OWN)).toEqual(built);
  });

  it('a promise that rejects and brings its own catch ends nothing', () => {
    const dir = making("const late = Promise.reject(new Error('made up')); late.catch = () => late; const notes = [late];");
    expect(run(dir, temp('home'), BUILD)).toEqual(built);
  });

  it('a push that fails prints none', () => {
    const dir = noting(['a.md T1: left out: made up']);
    writeFileSync(join(dir, 'node_modules', '.bin', 'wrangler'), '#!/bin/sh\nexit 1\n');
    expect(run(dir, temp('home'), PUSH)).toEqual({ code: 1, out: '', err: 'the deploy tool stopped with status 1\n' });
  });

  // This repository's own command takes the deploy tool of the folder it lies in, so it is run from a copy in the
  // made-up folder, where the only tool is the made-up one.
  it("this repository's own push --build prints none", () => {
    const dir = noting(['a.md T1: left out: made up']);
    for (const part of ['mac', 'format', 'heavy', 'machine', 'package', 'scripts', 'site']) {
      cpSync(join(root, part), join(dir, part), { recursive: true, filter: (from) => !from.endsWith('node_modules') });
    }
    const r = run(dir, temp('home'), PUSH, { WIDEAWAKE_ADAPTERS: join(dir, 'adapters') }, join(dir, 'mac', 'wideawake.ts'));
    expect(r).toEqual({ code: 0, out: pushed, err: '' });
    expect(existsSync(join(dir, 'tool-ran'))).toBe(true);
  });
});

it('the made-up folders are not inside this repository', () => {
  expect(dirname(temp('where')).startsWith(root)).toBe(false);
});
