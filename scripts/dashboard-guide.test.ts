// Holds docs/guide/dashboard.md to the package: what the page names is there, and the project it writes out works.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { packFrom } from './package.ts';

const ROOT = resolve(import.meta.dirname, '..');
const PAGE = join(ROOT, 'docs/guide/dashboard.md');
const page = existsSync(PAGE) ? readFileSync(PAGE, 'utf8') : '';

// The files the page gives: a line that is only a name in bold code, then a fenced block.
const files = new Map([...page.matchAll(/^\*\*`([^`\n]+)`\*\*\n+```[a-z]*\n([\s\S]*?)^```$/gm)].map((m) => [m[1]!, m[2]!]));

let root = '';
let dir = '';
let pkg = '';
const env = (more: Record<string, string> = {}): Record<string, string> => ({
  PATH: process.env.PATH ?? '', HOME: join(root, 'home'), TMPDIR: join(root, 'tmp'), LC_ALL: 'C',
  npm_config_cache: join(root, 'npm-cache'), npm_config_userconfig: join(root, 'no-npmrc'), npm_config_globalconfig: join(root, 'no-global-npmrc'),
  npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false',
  ...more,
});
const run = (command: string, args: string[], more?: Record<string, string>) => {
  const r = spawnSync(command, args, { cwd: dir, env: env(more), encoding: 'utf8', timeout: 120_000 });
  return { status: r.status, out: r.stdout ?? '', all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'dashboard-guide-')));
  dir = join(root, 'dashboard');
  for (const d of ['home', 'tmp', 'npm-cache', 'dashboard', 'pack']) mkdirSync(join(root, d));
  const { file } = packFrom(ROOT, join(root, 'pack'));
  for (const [name, text] of files) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  run('git', ['init', '-q', '-b', 'main']);
  run('git', ['config', 'user.name', 't']);
  run('git', ['config', 'user.email', 't@example.invalid']);
  if (files.size > 0) run('git', ['add', '--', ...files.keys()]);
  run('git', ['commit', '-q', '-m', 'first']);
  const installed = run('npm', ['install', '--offline', '--ignore-scripts', file]);
  if (installed.status !== 0) throw new Error(installed.all);
  pkg = join(dir, 'node_modules/wideawake');
  // The page has the reader install these; here they are ours, linked one by one.
  for (const name of ['typescript', '@types/node', 'undici-types']) {
    if (!existsSync(join(ROOT, 'node_modules', name))) continue;
    mkdirSync(dirname(join(dir, 'node_modules', name)), { recursive: true });
    symlinkSync(join(ROOT, 'node_modules', name), join(dir, 'node_modules', name));
  }
}, 180_000);
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('the project the page writes out', () => {
  it('has the files a dashboard needs', () => {
    expect([...files.keys()].sort()).toEqual(['.gitignore', 'adapters/shop/index.ts', 'deploy/wrangler.toml', 'package.json', 'tsconfig.json', 'work.json']);
  });

  it('passes the type check the page runs', () => {
    expect(page).toContain('\nnpx --no-install tsc\n');
    expect(run(process.execPath, [join(ROOT, 'node_modules/typescript/bin/tsc')])).toMatchObject({ status: 0, all: '' });
  });

  it('builds a list with the questions of work.json, in the folder the page names', () => {
    expect(page).toContain('\nnpx --no-install wideawake build\n');
    const r = run('npx', ['--no-install', 'wideawake', 'build']);
    expect(r).toMatchObject({ status: 0, out: expect.stringMatching(/^display\.json sha256 [0-9a-f]{64}\n$/) as string });
    expect(page).toContain('~/wideawake/shop/spool/display.json');
    const display = JSON.parse(readFileSync(join(root, 'home/wideawake/shop/spool/display.json'), 'utf8')) as { items: { fields: { name: string; text: string }[] }[] };
    const asked = (JSON.parse(files.get('work.json')!) as { questions: { question: string }[] }).questions.map((q) => q.question);
    expect(asked.length).toBeGreaterThan(0);
    expect(display.items.map((i) => i.fields.find((f) => f.name === 'question')!.text)).toEqual(asked);
  });

  it('shows what is on main, whatever branch is checked out', () => {
    const spool = join(root, 'home/wideawake/shop/spool/display.json');
    const main = run('git', ['rev-parse', 'refs/heads/main']).out.trim();
    expect(run('git', ['switch', '-q', '-c', 'piece/other']).status).toBe(0);
    try {
      writeFileSync(join(dir, 'work.json'), files.get('work.json')!.replace('Which colour', 'Which other colour'));
      expect(run('git', ['commit', '-q', '-m', 'on the branch', '--', 'work.json']).status).toBe(0);
      expect(run('npx', ['--no-install', 'wideawake', 'build']).status).toBe(0);
      const text = readFileSync(spool, 'utf8');
      expect(text).toContain('Which colour');
      expect(text).not.toContain('Which other colour');
      expect((JSON.parse(text) as { built: { commit: string } }).built.commit).toBe(main);
    } finally {
      run('git', ['switch', '-q', 'main']);
    }
  });

  it('says what the page says when nothing is committed on main', () => {
    const empty = join(root, 'empty');
    mkdirSync(empty);
    run('git', ['init', '-q', '-b', 'main', empty]);
    const r = run('npx', ['--no-install', 'wideawake', 'build', '--repo', empty]);
    expect(r).toMatchObject({ status: 1, out: '' });
    expect(r.all).toBe("could not read the project's records: Error\n  | refs/heads/main is not a commit\n");
    expect(page).toContain('With `refs/heads/main is not a commit`:');
  });

  it('names one id in the folder, the list and the deploy file, and one time zone', () => {
    const adapter = files.get('adapters/shop/index.ts')!;
    const deploy = files.get('deploy/wrangler.toml')!;
    expect(adapter).toContain("id: 'shop'");
    expect(deploy).toContain('PROJECT = "shop"');
    expect(/timeZone = '([^']+)'/.exec(adapter)![1]).toBe(/DAY_TIME_ZONE = "([^"]+)"/.exec(deploy)![1]);
  });

  it('has a deploy file that the deploy tool takes, and that opens no second address', () => {
    const deploy = files.get('deploy/wrangler.toml')!;
    // A line under a [heading] belongs to that heading, so these three stand before the first one.
    const [top, ...parts] = deploy.split(/^(?=\[)/m);
    for (const line of ['workers_dev = false', 'preview_urls = false', 'routes = [{ pattern = "dash.shop.example", custom_domain = true }]']) expect(top).toContain(`\n${line}\n`);
    const part = (heading: string) => parts.find((p) => p.startsWith(`${heading}\n`)) ?? '';
    expect(part('[assets]')).toMatch(/^binding = "ASSETS"\nrun_worker_first = true$/m);
    expect(part('[[d1_databases]]')).toMatch(/^binding = "DB"$/m);
    const out = join(root, 'out');
    const args = [join(ROOT, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '--dry-run', '--outdir', out, '--config', 'deploy/wrangler.toml'];
    expect(run(process.execPath, args, { WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' }).status).toBe(0);
    expect(existsSync(join(out, 'index.js'))).toBe(true);
  });
});

describe('what the page names', () => {
  it('every command is one the installed command has', () => {
    const usage = run('npx', ['--no-install', 'wideawake', 'no-such-command']).all;
    const real = new Set([...usage.matchAll(/^ {2}wideawake ([a-z-]+)/gm)].map((m) => m[1]!));
    const named = new Set([...page.matchAll(/(?<![\w-])wideawake ([a-z][a-z-]*)/g)].filter((m) => /[`\n ]$/.test(page.slice(0, m.index)) && inCode(m.index)).map((m) => m[1]!));
    expect(named.size).toBeGreaterThan(3);
    expect([...named].filter((n) => !real.has(n))).toEqual([]);
  });

  it('no command lets npx fetch a package by name: `wideawake` on the registry is not ours', () => {
    const calls = [...page.matchAll(/\bnpx (\S+)/g)].map((m) => m[1]!);
    expect(calls.length).toBeGreaterThan(3);
    expect(calls.filter((c) => c !== '--no-install')).toEqual([]);
  });

  it('every entry of the package, and no other', () => {
    const { exports } = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')) as { exports: Record<string, string> };
    const named = new Set([...page.matchAll(/`wideawake\/([a-z-]+)`/g)].map((m) => m[1]!));
    expect([...named].sort()).toEqual(Object.keys(exports).map((k) => k.slice(2)).sort());
  });

  it('every part an adapter may leave out has one row in the table', () => {
    const type = /^export interface Adapter \{\n([\s\S]*?)^\}/m.exec(readFileSync(join(ROOT, 'mac/registry.ts'), 'utf8'))![1]!;
    const optional = [...type.matchAll(/^ {2}(\w+)\?:/gm)].map((m) => m[1]!);
    const table = /^\| Part \|[^\n]*\n\|[-|]+\|\n((?:\|[^\n]*\n)+)/m.exec(page)![1]!;
    const rows = table.trim().split('\n').flatMap((l) => [...l.split('|')[1]!.matchAll(/`(\w+)`/g)].map((m) => m[1]!));
    expect(rows.sort()).toEqual(optional.sort());
  });

  it('every part a list must have has one row in its table', () => {
    const type = /^export interface Display \{\n([\s\S]*?)^\}/m.exec(readFileSync(join(ROOT, 'format/display.ts'), 'utf8'))![1]!;
    const needed = [...type.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]!).filter((n) => n !== 'format');
    const table = /^\| In the list \|[^\n]*\n\|[-|]+\|\n((?:\|[^\n]*\n)+)/m.exec(page)![1]!;
    const rows = table.trim().split('\n').map((l) => /^\| `(\w+)`/.exec(l)![1]!);
    expect(rows.filter((r) => r !== 'fields').sort()).toEqual(needed.sort());
  });

  it('every file of the package it names is in the package', () => {
    const named = [...page.matchAll(/node_modules\/wideawake\/([\w./-]*\w)/g)].map((m) => m[1]!);
    expect(named.length).toBeGreaterThan(3);
    expect(named.filter((f) => !existsSync(join(pkg, f)))).toEqual([]);
  });

  it('the file that the job starts is among the promised places', () => {
    expect(page).toContain('<string>/Users/owner/dashboard/node_modules/wideawake/package/bin.js</string>');
    const promised = /^## What is promised\n([\s\S]*?)^## /m.exec(page)![1]!;
    expect(promised).toContain('`package/bin.js`');
  });

  it('every link leads to a file', () => {
    const targets = [...page.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!).filter((t) => !/^[a-z]+:/.test(t) && !t.startsWith('#'));
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.filter((t) => !existsSync(resolve(dirname(PAGE), t.split('#')[0]!)))).toEqual([]);
  });

  it('the lines for the store and the push name the store and the file of the deploy file', () => {
    const store = /^database_name = "([^"]+)"$/m.exec(files.get('deploy/wrangler.toml')!)![1]!;
    const config = '--config deploy/wrangler.toml';
    expect(page).toContain(`\nnpx --no-install wrangler d1 create ${store}\n`);
    expect(page).toContain(`\nnpx --no-install wrangler d1 execute ${store} --remote --file node_modules/wideawake/site/schema.sql ${config} --yes\n`);
    expect(page).toContain(`\nnpx --no-install wideawake push --build --database ${store} ${config}\n`);
    expect(page).toContain(`\nnpx --no-install wrangler secret put READERS ${config}\n`);
    expect(page).toContain(`\nnpx --no-install wrangler deploy ${config}\n`);
  });

  it('every step and line that acts on the account is marked', () => {
    const acts = /wrangler (?:login|logout|d1|secret|deploy(?! --dry-run))|wideawake push|as in step (?:[5-9]|10)\b|of step (?:7|8)\b.*(?:run|again)|[Dd]o step (?:[5-9]|10)\b|and deploy\b/;
    let marked = false;
    const bare: string[] = [];
    for (const line of page.split('\n')) {
      if (line.startsWith('## ')) marked = line.endsWith('**[account]**');
      if (!marked && acts.test(line) && !line.includes('**[account]**')) bare.push(line);
    }
    expect(bare).toEqual([]);
    expect(page.match(/^## .*\*\*\[account\]\*\*$/gm)!.length).toBeGreaterThan(4);
  });

  it('says to refuse when the deploy tool offers to take over a name in use, before the deploy', () => {
    const asked = page.indexOf('`Update them to point to this script instead?`');
    expect(asked).toBeGreaterThan(-1);
    expect(page.slice(asked, asked + 80)).toContain('answer `n`');
    const byHand = page.indexOf('**You run the first deploy to a new name yourself, at a terminal. Never let a session do it.**');
    expect(byHand).toBeGreaterThan(-1);
    expect(byHand).toBeLessThan(asked);
    expect(asked).toBeLessThan(page.indexOf('\nnpx --no-install wrangler deploy --config'));
    expect(readFileSync(join(ROOT, 'node_modules/wrangler/wrangler-dist/cli.js'), 'utf8')).toContain('Update them to point to this script instead?');
  });

  it('installs from the address of a release file only, of a version that is not older than this one', () => {
    const named = [...page.matchAll(/^\s*(?:npm|pnpm|yarn|bun) (?:install|i|add)\b(.*)$/gm)].flatMap((m) => m[1]!.trim().split(/\s+/));
    const installs = named.filter((a) => !['--save-dev', 'wrangler', 'typescript', '@types/node'].includes(a));
    expect(installs.length).toBeGreaterThan(0);
    const now = readFileSync(join(ROOT, 'VERSION'), 'utf8').trim().split('.').map(Number);
    // The one repository: the one that the set-up guide clones.
    const ours = `${/^git clone (https:\/\/github\.com\/[\w-]+\/wideawake)\.git /m.exec(readFileSync(join(ROOT, 'docs/guide/set-up.md'), 'utf8'))![1]!}/releases/download/`;
    for (const address of installs) {
      expect(address.startsWith(ours), address).toBe(true);
      const m = /^v(\d+)\.(\d+)\.(\d+)\/wideawake-\1\.\2\.\3\.tgz$/.exec(address.slice(ours.length));
      expect(m, address).not.toBeNull();
      const at = m!.slice(1).map(Number);
      const first = at.findIndex((n, i) => n !== now[i]);
      expect(first === -1 || at[first]! > now[first]!, address).toBe(true);
    }
  });
});

// Whether a place on the page stands in a fenced block or between single backticks.
function inCode(index: number): boolean {
  const before = page.slice(0, index);
  if ((before.match(/^```/gm) ?? []).length % 2 === 1) return true;
  return (before.slice(before.lastIndexOf('\n') + 1).match(/`/g) ?? []).length % 2 === 1;
}
