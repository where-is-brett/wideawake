import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeBin, testCopy } from './courier/harness.ts';
import { check, type Options } from './selftest.ts';

// H6 takes the app's built-in plugins and nothing else; H7's admin-login line says what sitting step 4.6 checks. Its own
// copy of the small world mac/selftest-gate.test.ts builds.

vi.setConfig({ testTimeout: 300_000 });

const repo = join(import.meta.dirname, '..');
const DEST = '/usr/local/libexec/wideawake';
const AGENTS = '/Library/LaunchAgents';
const LABEL = 'local.wideawake';
const FILES: [string, number][] = [
  [`${DEST}/courier`, 0o555], [`${DEST}/wake`, 0o555], [`${DEST}/empty-mcp.json`, 0o444], [`${DEST}/settings`, 0o444],
  [`${AGENTS}/${LABEL}.courier.plist`, 0o644], [`${AGENTS}/${LABEL}.wake.plist`, 0o644],
];

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) {
    spawnSync('/bin/chmod', ['-R', 'u+w', r]);
    rmSync(r, { recursive: true, force: true });
  }
});

interface World { root: string; o: Options; logs: string; real: string; at: (p: string) => string }

const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const LOG = (t: string[], vars = 'HOME,LC_ALL,OLDPWD,PATH,PWD,SHLVL,_') =>
  t.map((s) => `${s} uid=502 vars=${vars} key=ok display=same outbox=0/0/0 waiting=0 flag=0`).join('\n') + '\n';

function world(): World {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'wideawake-selftest-stage1-'));
  roots.push(root);
  const home = join(root, 'home');
  const base = join(home, 'Shared', 'wideawake');
  const prefix = join(root, 'prefix');
  const logs = join(root, 'logs');
  for (const d of [join(base, 'state'), join(base, 'log'), logs, join(root, 'tmp'), join(prefix, DEST), join(prefix, AGENTS)]) mkdirSync(d, { recursive: true });
  let manifest = '';
  for (const [dest, mode] of FILES) {
    const text = `made-up ${dest}\n`;
    writeFileSync(join(prefix, dest), text);
    chmodSync(join(prefix, dest), mode);
    manifest += `${sha(text)}  ${dest}\n`;
  }
  mkdirSync(join(prefix, DEST, 'empty'));
  chmodSync(join(prefix, DEST, 'empty'), 0o555);
  chmodSync(join(prefix, DEST), 0o755);
  writeFileSync(join(base, 'log', 'courier.log'), LOG(['2026-12-03T12:00:00Z', '2026-12-03T12:01:00Z', '2026-12-03T12:02:01Z']));
  writeFileSync(join(base, 'state', 'wake-init.json'), JSON.stringify({
    type: 'system', subtype: 'init', tools: ['SendMessage'], mcp_servers: [], plugins: [], agents: [], skills: [], model: 'made-up-haiku-model', cwd: join(prefix, DEST, 'empty'),
  }) + '\n');
  writeFileSync(join(base, 'state', 'wake-result.json'), '{"type":"result","result":"sent"}\n');
  const bin = fakeBin(root, {
    launchctl: `printf '%s\\n' "$*" >> '${logs}/launchctl.log'`,
    ps: `case "$*" in
  *args=*) cat '${logs}/ps/args.'"$4" 2>/dev/null || echo unknown ;;
  *ppid=*) cat '${logs}/ps/ppid.'"$4" 2>/dev/null || cat '${logs}/ps/default-ppid' 2>/dev/null ;;
  *) echo '/usr/bin/some-program --flag' ;;
esac`,
  });
  // The shipped clock, the default, as mac/selftest.test.ts's world has it.
  const real = testCopy(join(repo, 'mac', 'courier', 'courier'), join(root, 'courier-copy'));
  const o: Options = {
    home, prefix, base, tmp: join(root, 'tmp'),
    markerFolders: [join(home, 'Shared', 'wideawake-marker'), join(home, 'Projects', 'wideawake-marker')],
    launchctl: join(bin, 'launchctl'), ps: join(bin, 'ps'),
    courier: real,
    owner: process.getuid!(), expect: sha(manifest), psSeconds: 0,
  };
  return { root, o, logs, real, at: (p) => join(base, p) };
}

const lines = async (w: World) => (await check(w.o)).lines;
const h = (ls: string[], n: string) => ls.filter((l) => new RegExp(`^(ok|FAIL) ${n} `).test(l));
const setPlugins = (w: World, plugins: unknown): void => {
  const init = JSON.parse(readFileSync(w.at('state/wake-init.json'), 'utf8'));
  init.plugins = plugins;
  writeFileSync(w.at('state/wake-init.json'), JSON.stringify(init) + '\n');
};
const builtin = (name: string, over: Record<string, unknown> = {}) => ({ name, path: 'builtin', source: `${name}@builtin`, ...over });

describe('H6 takes the built-in plugins, and only them', () => {
  it('passes the five entries a real run listed (made-up names here), and one or none', async () => {
    const w = world();
    setPlugins(w, ['cc-plugin-a', 'cc-plugin-b', 'cc-plugin-c', 'cc-plugin-d', 'cc-plugin-e'].map((n) => builtin(n)));
    expect(h(await lines(w), 'H6')[0]).toMatch(/^ok H6 /);
    setPlugins(w, [builtin('cc-plugin-a')]);
    expect(h(await lines(w), 'H6')[0]).toMatch(/^ok H6 /);
    setPlugins(w, []);
    expect(h(await lines(w), 'H6')[0]).toMatch(/^ok H6 /);
  });

  it.each([
    ['a source naming another origin', builtin('a', { source: 'a@some-market' })],
    ['a source for another name', builtin('a', { source: 'b@builtin' })],
    ['a source with a space before it', builtin('a', { source: ' a@builtin' })],
    ['a source with a space after it', builtin('a', { source: 'a@builtin ' })],
    ['a source with a space inside it', builtin('a', { source: 'a @builtin' })],
    ['a source in other case', builtin('a', { source: 'a@Builtin' })],
    ['a source with a suffix', builtin('a', { source: 'a@builtin2' })],
    ['no source', { name: 'a', path: 'builtin' }],
    ['a source that is not text', builtin('a', { source: 5 })],
    ['a path that is a folder', builtin('a', { path: '/Users/someone/plugins/a' })],
    ['a path with a space after builtin', builtin('a', { path: 'builtin ' })],
    ['a path in other case', builtin('a', { path: 'Builtin' })],
    ['no path', { name: 'a', source: 'a@builtin' }],
    ['no name', { path: 'builtin', source: 'a@builtin' }],
    ['a name that is not text', { name: 7, path: 'builtin', source: '7@builtin' }],
    ['a plain string', 'a'],
    ['a number', 3],
    ['null', null],
    ['a list', ['a']],
    ['an empty object', {}],
  ])('lists a plugin with %s', async (_n, entry) => {
    const w = world();
    setPlugins(w, [entry]);
    const line = h(await lines(w), 'H6')[0]!;
    expect(line).toMatch(/^FAIL H6 .*plugins listed: /);
  });

  it('lists only the entry that is not built in: one item in the list, not three', async () => {
    const w = world();
    setPlugins(w, [builtin('good-one'), builtin('bad-one', { source: 'bad-one@market' }), builtin('good-two')]);
    const line = h(await lines(w), 'H6')[0]!;
    expect(line).toMatch(/^FAIL H6 plugins listed: "/);
    expect(line).not.toMatch(/plugins listed: [^;]*", "/);
    setPlugins(w, [builtin('good-one'), builtin('bad-one', { source: 'bad-one@market' }), 'odd', builtin('good-two')]);
    expect(h(await lines(w), 'H6')[0]).toMatch(/plugins listed: [^;]*", "/);
  });

  it('names every listed plugin in full, each quoted with the default cap', async () => {
    const w = world();
    setPlugins(w, [builtin('plugin-one', { source: 'plugin-one@market' }), builtin('plugin-two', { path: '/somewhere/plugin-two' })]);
    const line = h(await lines(w), 'H6')[0]!;
    expect(line).toContain('plugins listed: "plugin-one", "plugin-two"');
    expect(line).not.toContain('[cut]');
    setPlugins(w, [builtin('x'.repeat(150), { source: 'other' }), builtin('y'.repeat(150), { source: 'other' })]);
    expect(h(await lines(w), 'H6')[0]).toContain(`plugins listed: "${'x'.repeat(150)}", "${'y'.repeat(150)}"`);
  });

  const editInit = (w: World, f: (i: Record<string, unknown>) => void): void => {
    const init = JSON.parse(readFileSync(w.at('state/wake-init.json'), 'utf8'));
    f(init);
    writeFileSync(w.at('state/wake-init.json'), JSON.stringify(init) + '\n');
  };

  it('names every tool of the "tools are" FAIL line in full, each quoted with the default cap', async () => {
    const w = world();
    editInit(w, (i) => { i.tools = ['made-up-tool-one', 'made-up-tool-two']; });
    expect((await lines(w)).find((l) => l.startsWith('FAIL H6'))).toContain('tools are ["made-up-tool-one", "made-up-tool-two"], not [SendMessage]');
    editInit(w, (i) => { i.tools = ['a'.repeat(150), 'b'.repeat(150)]; });
    expect((await lines(w)).find((l) => l.startsWith('FAIL H6'))).toContain(`tools are ["${'a'.repeat(150)}", "${'b'.repeat(150)}"]`);
  });

  it('names every MCP server of the "MCP servers listed" FAIL line in full, each quoted with the default cap', async () => {
    const w = world();
    editInit(w, (i) => { i.mcp_servers = [{ name: 'made-up-server-one' }, { name: 'made-up-server-two' }]; });
    const line = (await lines(w)).find((l) => l.startsWith('FAIL H6'))!;
    expect(line).toContain('MCP servers listed: "made-up-server-one", "made-up-server-two"');
    expect(line).not.toContain('[cut]');
    editInit(w, (i) => { i.mcp_servers = [{ name: 'a'.repeat(150) }, { name: 'b'.repeat(150) }]; });
    expect((await lines(w)).find((l) => l.startsWith('FAIL H6'))).toContain(`MCP servers listed: "${'a'.repeat(150)}", "${'b'.repeat(150)}"`);
  });

  it('lists a plugins value that is not a list', async () => {
    const w = world();
    setPlugins(w, 'x');
    expect(h(await lines(w), 'H6')[0]).toMatch(/^FAIL H6 .*plugins listed: "/);
    setPlugins(w, builtin('a'));
    expect(h(await lines(w), 'H6')[0]).toMatch(/^FAIL H6 .*plugins listed: "/);
  });

  it('keeps every other H6 check: a built-in plugin does not excuse an MCP server, a tool, a model or a folder', async () => {
    const edits: [(i: Record<string, unknown>) => void, RegExp][] = [
      [(i) => { i.mcp_servers = [{ name: 'x' }]; }, /MCP/],
      [(i) => { i.tools = ['SendMessage', 'Bash']; }, /tools/],
      [(i) => { i.model = 'made-up-opus-model'; }, /model/],
      [(i) => { i.cwd = '/Users/someone/Projects'; }, /working folder/],
      [(i) => { i.skills = ['wideawake-marker']; }, /skill/],
      [(i) => { i.agents = ['wideawake-marker']; }, /agent/],
    ];
    for (const [edit, re] of edits) {
      const w = world();
      const init = JSON.parse(readFileSync(w.at('state/wake-init.json'), 'utf8'));
      init.plugins = [builtin('cc-plugin-a')];
      edit(init);
      writeFileSync(w.at('state/wake-init.json'), JSON.stringify(init) + '\n');
      expect(h(await lines(w), 'H6')[0]).toMatch(re);
    }
  });
});

describe("H7's admin-login line says what sitting step 4.6 checks", () => {
  it('names the two launchctl facts of 4.6, in its terms, and not the old two-minute log wait', async () => {
    const w = world();
    const line = (await lines(w)).find((l) => l.startsWith('UNCHECKED H7 the admin login'))!;
    expect(line).toBeDefined();
    expect(line).toContain("in the admin account's own login, after a log out and back in");
    expect(line).toMatch(/courier/);
    expect(line).toMatch(/runs/);
    expect(line).toContain('last exit code = 0');
    expect(line).toMatch(/wake/);
    expect(line).toMatch(/state/);
    expect(line).not.toMatch(/no new log line|two minutes/);
    expect(line.split('\n')).toHaveLength(1);
  });
});
