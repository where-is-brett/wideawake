import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../format/example-display.ts';

// The installed command works for the folder it is run in: its adapters and its deploy tool are that folder's.
// Every row starts a real process in a made-up project folder, with HOME in a temporary folder and an environment
// built from nothing. No row can reach a real deploy tool: the only one here is a made-up script.
const root = join(import.meta.dirname, '..');
const BIN = join(root, 'package', 'bin.ts');
const NOW = '2026-12-09T10:00:00.000Z';
// A config that is not there: a deploy tool reached by mistake would have nothing to act on.
const TARGET = ['--database', 'some-store', '--config', 'no-such/wrangler.toml'];

const made: string[] = [];
const temp = (prefix: string): string => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
};
afterAll(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

// An adapter with only what every adapter must have, and a repository when the row gives one.
function adapter(folder: string, name: string, repo: string | null = '/made-up/repo', display: unknown = exampleDisplay): void {
  mkdirSync(join(folder, name), { recursive: true });
  const lines = [
    "export const timeZone = 'UTC';",
    `export const build = () => ({ display: ${JSON.stringify({ ...(display as object), project: { ...exampleDisplay.project, id: name }, heavy: undefined })} });`,
    ...(repo === null ? [] : [`export const defaultRepo = ${JSON.stringify(repo)};`]),
    '',
  ];
  writeFileSync(join(folder, name, 'index.ts'), lines.join('\n'));
}

function project(...names: string[]): string {
  const dir = temp('project-folder-');
  writeFileSync(join(dir, 'package.json'), '{ "private": true, "type": "module" }\n');
  for (const name of names) adapter(join(dir, 'adapters'), name);
  return dir;
}

// The project's own deploy tool, made up: it writes its arguments, one to a line, into a file.
function madeUpTool(dir: string): string {
  const bin = join(dir, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  const said = join(temp('project-folder-said-'), 'arguments');
  writeFileSync(join(bin, 'wrangler'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${said}'\n`, { mode: 0o755 });
  return said;
}

function run(cwd: string, args: string[], set: Record<string, string> = {}, script = BIN) {
  const home = temp('project-folder-home-');
  const env = { PATH: process.env['PATH'] ?? '', HOME: home, TMPDIR: temp('project-folder-tmp-'), WRANGLER_SEND_METRICS: 'false', ...set };
  const r = spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8', timeout: 60_000 });
  return { result: { code: r.status, out: r.stdout, err: r.stderr }, home };
}

const filesIn = (dir: string): string[] => (readdirSync(dir, { recursive: true }) as string[]).sort();
const refused = (line: string) => ({ code: 2, out: '', err: `${line}\n` });
const NO_ADAPTER = "wideawake: no adapters/<name>/index.ts in this folder; run it in your dashboard's folder";
// With two adapters, each command is told only what it can take.
const TWO = 'wideawake: more than one adapter here (alpha, beta); ';
const TWO_FOR_BUILD = `${TWO}name one with --project <name>`;
const TWO_FOR_SELFTEST = `${TWO}selftest needs a folder with one`;
const TWO_FOR_OTHERS = `${TWO}name one before the command, with --list <path> --project <name>`;
const twoLine = (args: string[]): string => (args[0] === 'push' ? TWO_FOR_BUILD : args[0] === 'selftest' ? TWO_FOR_SELFTEST : TWO_FOR_OTHERS);
// The other commands that need an adapter; build has rows of its own.
const NEEDING: [string, string[]][] = [
  ['allowance', ['allowance', '5']],
  ['chat', ['chat']],
  ['lead', ['lead', 'someone']],
  ['selftest check', ['selftest', 'check']],
  ['answers', ['answers']],
  ['heavy', ['heavy']],
  ['answer-key', ['answer-key']],
  ['push --build', ['push', '--build', ...TARGET]],
];
const USAGE = `usage:
  wideawake [--list <path> --project <id>] <command> …   (both options first, or neither; not with selftest)
  wideawake build [--project <name>] [--repo <path>] [--now <iso>]
  wideawake allowance <0-100>
  wideawake chat
  wideawake chat reply <item> <text>
  wideawake chat settle <item>
  wideawake lead <name> [--chat <seconds>] [--tap <seconds>] [--cap <seconds>]
  wideawake selftest plant|check|remove [--prefix <dir>] [--expect <hash>]   (--expect: check only)
  wideawake push (--build [--project <id>] | --file <path> --sha256 <hex> | --example) --database <name> --config <path>
  wideawake answers [--repo <path>] [--now <iso>]
  wideawake answers landed <commit> <id>…
  wideawake answers refuse <id> [--repo <path>] [--now <iso>]
  wideawake heavy [--repo <path>] [--now <iso>]
  wideawake answer-key
`;
const pushed = { code: 0, out: expect.stringMatching(/^pushed 8 items, sha256 [0-9a-f]{64}\n$/), err: '' };
const toolArguments = [
  'd1', 'execute', 'some-store', '--remote', '--file', expect.stringMatching(/wideawake-push-[0-9a-f]{16}\.sql$/), '--config', 'no-such/wrangler.toml', '--yes', '',
];

// The line, code 2, nothing made under home or in the project folder, and no deploy tool run.
function expectRefusedAndNothingMade(dir: string, args: string[], line: string): void {
  const said = madeUpTool(dir);
  const before = filesIn(dir);
  const r = run(dir, args);
  expect(r.result).toEqual(refused(line));
  expect(filesIn(r.home)).toEqual([]);
  expect(filesIn(dir)).toEqual(before);
  expect(existsSync(said)).toBe(false);
}

const built = { code: 0, out: expect.stringMatching(/^display\.json sha256 [0-9a-f]{64}\n$/), err: '' };

// What a build for one adapter left under home: the only spool there, holding the display it named.
function expectBuilt(r: ReturnType<typeof run>, name: string): void {
  expect(r.result).toEqual(built);
  expect(readdirSync(join(r.home, 'wideawake'))).toEqual([name]);
  const display = readFileSync(join(r.home, 'wideawake', name, 'spool', 'display.json'));
  expect(r.result.out).toBe(`display.json sha256 ${createHash('sha256').update(display).digest('hex')}\n`);
}

describe('the command in a project folder', () => {
  it('build finds adapters/ in the folder it is run in, and writes the spool under home', () => {
    expectBuilt(run(project('alpha'), ['build', '--now', NOW]), 'alpha');
  });

  it('in a folder without an adapter it says so and makes nothing', () => {
    const dir = project();
    const before = filesIn(dir);
    const r = run(dir, ['build']);
    expect(r.result).toEqual(refused(NO_ADAPTER));
    expect(filesIn(r.home)).toEqual([]);
    expect(filesIn(dir)).toEqual(before);
  });

  it.each(NEEDING)('in a folder without an adapter, %s says so and makes nothing', (_command, args) => {
    expectRefusedAndNothingMade(project(), args, NO_ADAPTER);
  });

  it('with two adapters it takes neither', () => {
    const dir = project('beta', 'alpha');
    const before = filesIn(dir);
    const r = run(dir, ['build']);
    expect(r.result).toEqual(refused(TWO_FOR_BUILD));
    expect(filesIn(r.home)).toEqual([]);
    expect(filesIn(dir)).toEqual(before);
  });

  it.each(NEEDING)('with two adapters, %s takes neither', (_command, args) => {
    expectRefusedAndNothingMade(project('beta', 'alpha'), args, twoLine(args));
  });

  // A command added to the usage text and to neither place here would take the first of the two adapters.
  it('every command of the usage text is refused with two adapters, or needs none', () => {
    const [head, options, ...lines] = run(project(), []).result.err.trimEnd().split('\n');
    expect([head, options?.startsWith('  wideawake [--list ')]).toEqual(['usage:', true]);
    const names = lines.map((l) => /^ {2}wideawake ([a-z][a-z-]*)(?: |$)/.exec(l)?.[1]);
    expect(names).not.toContain(undefined);
    expect(names).toEqual(expect.arrayContaining(['build', 'push', 'answer-key']));
    // The commands that need no adapter. push is apart: it needs one only with --build, which has rows of its own.
    const NONE: string[] = [];
    const dir = project('alpha', 'beta');
    const taken = [...new Set(names as string[])]
      .filter((name) => name !== 'push' && !NONE.includes(name))
      .filter((name) => {
        const { code, out, err } = run(dir, [name]).result;
        return !(code === 2 && out === '' && err.startsWith(TWO));
      });
    expect(taken).toEqual([]);
  });

  it('with two adapters, the word --project as the text of a message names nothing', () => {
    expectRefusedAndNothingMade(project('beta', 'alpha'), ['chat', 'reply', 'B1', '--project'], TWO_FOR_OTHERS);
  });

  it.each(['', 'relative'])('a WIDEAWAKE_ADAPTERS of %j is said in one line', (value) => {
    const r = run(project('alpha'), ['build'], { WIDEAWAKE_ADAPTERS: value });
    expect(r.result).toEqual(refused('WIDEAWAKE_ADAPTERS must be an absolute folder'));
    expect(filesIn(r.home)).toEqual([]);
  });

  it('the ledger takes no repository from an adapter without defaultRepo', () => {
    const adapters = temp('project-folder-adapters-');
    adapter(adapters, 'alpha', null);
    const out = temp('project-folder-ledger-');
    const r = run(project(), ['--out', out], { WIDEAWAKE_ADAPTERS: adapters }, join(root, 'mac', 'ledger.ts'));
    expect(r.result).toEqual({ code: 0, out: `wrote ledger.csv and summary.md in ${out}\n`, err: '' });
    expect(filesIn(out)).toEqual(['ledger.csv', 'summary.md']);
  });

  it('with two adapters, a leading --list and --project take the one named, and its spool is the list\'s', () => {
    const at = temp('project-folder-list-');
    const list = join(at, 'machine.list');
    const lines = [
      'format=1',
      'user=someone',
      `rules_page=${join(at, 'rules.md')}`,
      `managed_settings=${join(at, 'managed.json')}`,
      `project.beta.repo=${join(at, 'repo')}`,
      `project.beta.spool=${join(at, 'base')}`,
      '',
    ];
    writeFileSync(list, lines.join('\n'), { mode: 0o600 });
    const r = run(project('alpha', 'beta'), ['--list', list, '--project', 'beta', 'build', '--now', NOW]);
    expect(r.result).toEqual(built);
    const display = readFileSync(join(at, 'base', 'spool', 'display.json'));
    expect(r.result.out).toBe(`display.json sha256 ${createHash('sha256').update(display).digest('hex')}\n`);
    expect(filesIn(r.home)).toEqual([]);
  });

  it('with two adapters, a call without a command prints the usage', () => {
    expect(run(project('alpha', 'beta'), []).result).toEqual({ code: 2, out: '', err: `${USAGE}  wideawake keeper [--project <name>]\n` });
  });

  it('with two adapters, push --example needs neither', () => {
    const dir = project('alpha', 'beta');
    const said = madeUpTool(dir);
    expect(run(dir, ['push', '--example', ...TARGET]).result).toEqual(pushed);
    expect(readFileSync(said, 'utf8').split('\n')).toEqual(toolArguments);
  });

  it("with two adapters, push --build --project pushes that one's display", () => {
    const other = structuredClone(exampleDisplay);
    other.items[0]!.fields[0]!.text = 'A made-up line of the second one';
    const dir = project('alpha');
    adapter(join(dir, 'adapters'), 'beta', '/made-up/repo', other);
    const said = madeUpTool(dir);
    // The hash a build of each gives, to tell the two displays apart.
    const [alpha, beta] = ['alpha', 'beta'].map((name) => run(dir, ['build', '--project', name]).result.out.replace('display.json sha256 ', ''));
    expect(beta).toMatch(/^[0-9a-f]{64}\n$/);
    expect(beta).not.toBe(alpha);
    const r = run(dir, ['push', '--build', '--project', 'beta', ...TARGET]);
    expect(r.result).toEqual({ code: 0, out: `pushed 8 items, sha256 ${beta}`, err: '' });
    expect(readFileSync(said, 'utf8').split('\n')).toEqual(toolArguments);
  });

  it('with two adapters, --project takes the one named', () => {
    expectBuilt(run(project('alpha', 'beta'), ['build', '--project', 'beta', '--now', NOW]), 'beta');
  });

  it.each([
    ['build', ['build'], 'wideawake: which repository? Give --repo, or defaultRepo in the adapter'],
    ['push', ['push', '--build', ...TARGET], 'wideawake: which repository? Set defaultRepo in the adapter'],
    ['heavy', ['heavy'], 'wideawake: which repository? Set defaultRepo in the adapter'],
  ])('%s without a repository says which setting is missing', (_command, args, line) => {
    const dir = project();
    adapter(join(dir, 'adapters'), 'alpha', null);
    const said = madeUpTool(dir);
    expect(run(dir, args).result).toEqual(refused(line));
    expect(existsSync(said)).toBe(false);
  });

  it('push --example without wrangler says how to get it', () => {
    const r = run(project(), ['push', '--example', ...TARGET]);
    expect(r.result).toEqual({ code: 1, out: '', err: 'the deploy tool is not installed in this project: npm install --save-dev wrangler\n' });
  });

  it("push runs the project's own deploy tool", () => {
    const dir = project();
    const said = madeUpTool(dir);
    const r = run(dir, ['push', '--example', ...TARGET]);
    expect(r.result).toEqual(pushed);
    expect(readFileSync(said, 'utf8').split('\n')).toEqual(toolArguments);
  });

  it('WIDEAWAKE_ADAPTERS still wins over the folder', () => {
    const elsewhere = temp('project-folder-adapters-');
    adapter(elsewhere, 'gamma');
    expectBuilt(run(project('alpha'), ['build', '--now', NOW], { WIDEAWAKE_ADAPTERS: elsewhere }), 'gamma');
  });

  it('run from this repository, nothing is different', () => {
    const r = run(project(), [], {}, join(root, 'mac', 'wideawake.ts'));
    expect(r.result).toEqual({ code: 2, out: '', err: USAGE });
    expect(filesIn(r.home)).toEqual([]);
  });
});
