import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const adaptersDir = join(root, 'examples', 'adapters');
const adapterName = 'tea-stand';
const fixtureText = readFileSync(join(adaptersDir, adapterName, 'fixtures', 'status.json'), 'utf8');

let adaptersBefore: string | undefined;
beforeAll(() => {
  adaptersBefore = process.env['WIDEAWAKE_ADAPTERS'];
  process.env['WIDEAWAKE_ADAPTERS'] = adaptersDir;
});
afterAll(() => {
  if (adaptersBefore === undefined) delete process.env['WIDEAWAKE_ADAPTERS'];
  else process.env['WIDEAWAKE_ADAPTERS'] = adaptersBefore;
});

const gitEnv = { PATH: '/usr/bin:/bin' };
function makeRepo(text: string): string {
  const repo = mkdtempSync(join(tmpdir(), 'wideawake-repo-'));
  const g = (...a: string[]) =>
    spawnSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { env: gitEnv });
  g('init', '-q', '-b', 'main');
  mkdirSync(join(repo, 'docs', 'product'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'product', 'status.json'), text);
  g('add', '.');
  g('commit', '-q', '-m', 'status');
  return repo;
}

function wideawakeRun(args: string[], spool: string) {
  const r = spawnSync('node', [join(root, 'mac', 'wideawake.ts'), ...args], {
    env: { ...process.env, WIDEAWAKE_SPOOL: spool, HOME: mkdtempSync(join(tmpdir(), 'wideawake-home-')) },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const spoolOf = () => mkdtempSync(join(tmpdir(), 'wideawake-spool-'));
const NOW = ['--now', '2026-12-02T09:00:00Z'];

test('build prints display.json sha256 and exits 0', () => {
  const spool = spoolOf();
  const repo = makeRepo(fixtureText);
  const r = wideawakeRun(['build', '--repo', repo, ...NOW], spool);
  expect(r.code).toBe(0);
  expect(r.out).toMatch(/^display\.json sha256 [0-9a-f]{64}\n$/);
  expect(existsSync(join(spool, 'display.json'))).toBe(true);
});

test('a text that begins with U+FEFF is named on the error output, and the build still exits 0', () => {
  const spool = spoolOf();
  const repo = makeRepo(fixtureText.replace('Which tea first?', '\\uFEFFWhich tea first?'));
  const r = wideawakeRun(['build', '--repo', repo, ...NOW], spool);
  expect(r.code).toBe(0);
  expect(r.out).toMatch(/^display\.json sha256 [0-9a-f]{64}\n$/);
  expect(r.err).toBe('items[0].fields[0].text begins with an invisible character (U+FEFF). An answer to this item will be refused until that character is out of the record.\n');
});

test('a refusal prints only the refused lines, no text, writes nothing, exits 1', () => {
  const spool = spoolOf();
  const repo = makeRepo(fixtureText.replace(/"question": "[^"]*"/, '"question": "Call 416 555 0187"'));
  const r = wideawakeRun(['build', '--repo', repo, ...NOW], spool);
  expect(r.code).toBe(1);
  const lines = r.out.trimEnd().split('\n');
  expect(lines.length).toBeGreaterThan(0);
  for (const l of lines) expect(l).toMatch(/^refused: \S+ (email|phone)$/);
  expect(r.out).not.toMatch(/416|555|0187/);
  expect(existsSync(join(spool, 'display.json'))).toBe(false);
});

test('no command, an unknown command, and a bad allowance exit 2', () => {
  const spool = spoolOf();
  expect(wideawakeRun([], spool).code).toBe(2);
  expect(wideawakeRun(['nonsense'], spool).code).toBe(2);
  expect(wideawakeRun(['allowance', '101'], spool).code).toBe(2);
  expect(wideawakeRun(['allowance', '0x10'], spool).code).toBe(2);
  expect(wideawakeRun(['allowance', '4', '5'], spool).code).toBe(2);
  expect(wideawakeRun(['build', '--project', 'toString'], spool).code).toBe(2);
  expect(wideawakeRun(['build', '--repo', '--now', 'x'], spool).code).toBe(2);
});

test('allowance writes the file and exits 0', () => {
  const spool = spoolOf();
  expect(wideawakeRun(['allowance', '42'], spool).code).toBe(0);
  expect(JSON.parse(readFileSync(join(spool, 'allowance.json'), 'utf8')).usedPercent).toBe(42);
});

test('push with a bad argument exits 2 and runs nothing', () => {
  const spool = spoolOf();
  const t = ['--database', 'some-store', '--config', 'some/wrangler.toml'];
  expect(wideawakeRun(['push'], spool).code).toBe(2);
  expect(wideawakeRun(['push', '--example'], spool).code).toBe(2);
  expect(wideawakeRun(['push', ...t], spool).code).toBe(2);
  expect(wideawakeRun(['push', '--example', '--build', ...t], spool).code).toBe(2);
  expect(wideawakeRun(['push', '--file', 'x.json', ...t], spool).code).toBe(2);
  expect(wideawakeRun(['push', '--example', '--sha256', 'a'.repeat(64), ...t], spool).code).toBe(2);
  expect(wideawakeRun(['push', '--example', '--project', 'p', ...t], spool).code).toBe(2);
  expect(wideawakeRun(['push', '--example', 'stray', ...t], spool).code).toBe(2);
  expect(wideawakeRun(['push', '--example', '--database', '--config', 'c'], spool).code).toBe(2);
});

test('push --file with a different sha256 exits 1 before the deploy tool is reached', () => {
  const spool = spoolOf();
  const file = join(spool, 'x.json');
  writeFileSync(file, '{}');
  const r = wideawakeRun(['push', '--file', file, '--sha256', 'a'.repeat(64), '--database', 'some-store', '--config', 'some/wrangler.toml'], spool);
  expect(r.code).toBe(1);
  expect(r.err).toContain('differs');
});

test('chat and lead with a bad argument exit 2 and write nothing', () => {
  const spool = spoolOf();
  expect(wideawakeRun(['chat', 'nonsense'], spool).code).toBe(2);
  expect(wideawakeRun(['chat', 'reply', '../x', 'hi'], spool).code).toBe(2);
  expect(wideawakeRun(['chat', 'settle'], spool).code).toBe(2);
  expect(wideawakeRun(['lead', 'x; rm'], spool).code).toBe(2);
  expect(wideawakeRun(['lead'], spool).code).toBe(2);
  expect(existsSync(join(spool, 'lead'))).toBe(false);
  expect(existsSync(join(spool, 'outbox'))).toBe(false);
});

test('a link at display.json or allowance.json is refused and its target is untouched', () => {
  const spool = spoolOf();
  const target = join(spool, 'target.txt');
  writeFileSync(target, 'keep');
  symlinkSync(target, join(spool, 'allowance.json'));
  const a = wideawakeRun(['allowance', '10'], spool);
  expect(a.code).toBe(2);
  expect(readFileSync(target, 'utf8')).toBe('keep');

  symlinkSync(target, join(spool, 'display.json'));
  const b = wideawakeRun(['build', '--repo', makeRepo(fixtureText), ...NOW], spool);
  expect(b.code).toBe(1);
  expect(readFileSync(target, 'utf8')).toBe('keep');
});
