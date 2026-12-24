import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findProjectNames, loadPrivateWords } from './no-project-names.ts';

const words = ['marlo', 'quillon'];
const hitIn = (path: string, text: string) => findProjectNames([{ path, text }], words);

test('flags a method word outside adapters/', () => {
  expect(findProjectNames([{ path: 'site/src/x.ts', text: 'const s = "stream";' }], words)).toEqual([{ path: 'site/src/x.ts', line: 1, word: 'stream' }]);
});
test('allows adapters/, docs/ and words that only contain a method word', () => {
  expect(findProjectNames([
    { path: 'adapters/marlo-platform/map.ts', text: 'Marlo stream turn brief' },
    { path: 'docs/x.md', text: 'Marlo' },
    { path: 'site/src/y.ts', text: 'return new ReadableStream(); briefly; turnstile' },
  ], words)).toEqual([]);
});
test('skips the root CLAUDE.md only, not one in a subfolder', () => {
  expect(hitIn('CLAUDE.md', 'Marlo')).toEqual([]);
  expect(hitIn('site/CLAUDE.md', 'Marlo')).toEqual([{ path: 'site/CLAUDE.md', line: 1, word: 'marlo' }]);
});
test('the private words match as substrings, any case', () => {
  const hit = (text: string) => hitIn('site/a.ts', text).map((f) => f.word);
  expect(hit('class MarloAdapter {}')).toEqual(['marlo']);
  expect(hit('const marlo_platform = 1')).toEqual(['marlo']);
  expect(hit('QUILLONfoo')).toEqual(['quillon']);
});
test('stream, brief, turn and trailer match as whole words after splitting on non-letters and camelCase', () => {
  const hit = (text: string) => hitIn('site/a.ts', text).map((f) => f.word);
  expect(hit('const streamId = 1')).toEqual(['stream']);
  expect(hit('stream_name, my-brief, Turns')).toEqual(['stream', 'brief', 'turns']);
  expect(hit('return briefly; turnstile; trailerless')).toEqual([]);
  expect(hit('new ReadableStream(); new WritableStream(); new TransformStream()')).toEqual([]);
  expect(hit('ReadableStream streamId')).toEqual(['stream']);
});
test('a line ending in // adapter-registry is checked like any other, in any file', () => {
  const marked = "  'marlo-platform': () => import('../adapters/marlo-platform/index.ts'), // adapter-registry";
  const marked2 = "const a = 'marlo'; // adapter-registry";
  for (const path of ['mac/registry.ts', 'mac/wideawake.ts', 'site/src/x.ts', 'format/x.ts', 'registry.ts']) {
    expect(hitIn(path, marked)).toEqual([{ path, line: 1, word: 'marlo' }, { path, line: 1, word: 'marlo' }]);
    expect(hitIn(path, marked2)).toEqual([{ path, line: 1, word: 'marlo' }]);
  }
});
test('stream-json is allowed as one whole name, and a bare stream or a longer name is still caught', () => {
  const hit = (text: string) => hitIn('site/a.ts', text).map((f) => f.word);
  expect(hit("'--output-format', 'stream-json'")).toEqual([]);
  expect(hit('stream')).toEqual(['stream']);
  expect(hit('streamId')).toEqual(['stream']);
  expect(hit('stream-jsonx')).toEqual(['stream']);
  expect(hit('my-stream-json')).toEqual(['stream']);
  expect(hit('stream-json streamId')).toEqual(['stream']);
});
test('stream_event is allowed as one whole name, and a longer name is still caught', () => {
  const hit = (text: string) => hitIn('site/a.ts', text).map((f) => f.word);
  expect(hit("type: 'stream_event'")).toEqual([]);
  expect(hit('stream_events')).toEqual(['stream']);
  expect(hit('my-stream_event')).toEqual(['stream']);
  expect(hit('stream_event streamId')).toEqual(['stream']);
});
test("the model's service's own end_turn and text/event-stream are allowed as whole names, and longer ones are still caught", () => {
  const hit = (text: string) => hitIn('site/a.ts', text).map((f) => f.word);
  expect(hit("stop_reason: 'end_turn'")).toEqual([]);
  expect(hit("'content-type': 'text/event-stream'")).toEqual([]);
  expect(hit('end_turns')).toEqual(['turns']);
  expect(hit('my-end_turn')).toEqual(['turn']);
  expect(hit('event-stream')).toEqual(['stream']);
  expect(hit('text/event-streams')).toEqual(['streams']);
  expect(hit('end_turn turn text/event-stream stream')).toEqual(['turn', 'stream']);
});
test('core/ may use the method words but never the private words', () => {
  expect(hitIn('core/scripts/lib/records.mjs', 'stream brief turn trailer')).toEqual([]);
  expect(hitIn('core/scripts/lib/records.mjs', 'Quillon')).toEqual([{ path: 'core/scripts/lib/records.mjs', line: 1, word: 'quillon' }]);
});
test('examples/ may use the method words, like core/', () => {
  expect(hitIn('examples/tea-stand/files/scope-prices.md', 'kind: scope\nstream: prices\n## Turns\nbrief: price-list trailer')).toEqual([]);
});
test('examples/ never holds the private words', () => {
  expect(hitIn('examples/tea-stand/demo.ts', 'Marlo')).toEqual([{ path: 'examples/tea-stand/demo.ts', line: 1, word: 'marlo' }]);
});
test('shadow/ is skipped like adapters/', () => {
  expect(hitIn('shadow/marlo-platform/wideawake.yaml', 'Marlo Quillon stream')).toEqual([]);
});
test('a made-up word in site/a.ts is found, in docs/a.md is skipped', () => {
  expect(hitIn('site/a.ts', 'let x = "quillon"')).toEqual([{ path: 'site/a.ts', line: 1, word: 'quillon' }]);
  expect(hitIn('docs/a.md', 'quillon')).toEqual([]);
});
test('with no private word the scan finds no private word', () => {
  expect(findProjectNames([{ path: 'site/a.ts', text: 'marlo quillon' }], [])).toEqual([]);
});
test('the published address passes only as the PAGE line of the installer', () => {
  const file = 'core/install/wideawake-installer';
  const line = `PAGE=${'https'}://github.com/marlo/made-up.repo`;
  expect(hitIn(file, `ok\n${line}\nok`)).toEqual([]);
  const found = [['core/install/other', line], [file, `${line} `], [file, `${line} # more`], [file, `x ${line}`], [file, line.replace('https', 'http')]];
  for (const [path, text] of found) expect(hitIn(path, text), `${path}: ${text}`).toEqual([{ path, line: 1, word: 'marlo' }]);
});
test('NOTICE is skipped; NOTICE.md and docs/NOTICE are not skipped by that rule', () => {
  expect(hitIn('NOTICE', 'Copyright marlo')).toEqual([]);
  expect(hitIn('NOTICE.md', 'Copyright marlo')).toEqual([{ path: 'NOTICE.md', line: 1, word: 'marlo' }]);
  expect(hitIn('site/NOTICE', 'Copyright marlo')).toEqual([{ path: 'site/NOTICE', line: 1, word: 'marlo' }]);
  expect(hitIn('docs/NOTICE', 'stream')).toEqual([]);
});

function tree(): string {
  return mkdtempSync(join(tmpdir(), 'names-'));
}
function put(root: string, rel: string, text: string): void {
  const file = join(root, rel);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
}

test('loadPrivateWords merges two adapters/*/names.txt and the home file, lower-cased, comments and blanks skipped', () => {
  const root = tree();
  const home = tree();
  put(root, 'adapters/a/names.txt', '# note\nMarlo\n\n  Quillon  \n');
  put(root, 'adapters/b/names.txt', 'Zephyrine\r\n');
  put(home, '.wideawake/private-words', '# mine\nOrmund\n');
  const got = loadPrivateWords(root, {}, home);
  expect([...got.words].sort()).toEqual(['marlo', 'ormund', 'quillon', 'zephyrine']);
  expect(got.from.length).toBe(3);
});
test('loadPrivateWords reads the file WIDEAWAKE_PRIVATE_WORDS names instead of the home file', () => {
  const root = tree();
  const home = tree();
  const other = tree();
  put(home, '.wideawake/private-words', 'homeword\n');
  put(other, 'list.txt', 'Envword\n');
  const got = loadPrivateWords(root, { WIDEAWAKE_PRIVATE_WORDS: join(other, 'list.txt') }, home);
  expect(got.words).toEqual(['envword']);
});
test('loadPrivateWords refuses a WIDEAWAKE_PRIVATE_WORDS that names a missing file, naming the variable', () => {
  const root = tree();
  const home = tree();
  put(home, '.wideawake/private-words', 'homeword\n');
  expect(() => loadPrivateWords(root, { WIDEAWAKE_PRIVATE_WORDS: join(tree(), 'nope.txt') }, home)).toThrow(/WIDEAWAKE_PRIVATE_WORDS/);
});
test('run as a script, a WIDEAWAKE_PRIVATE_WORDS naming a missing file exits non-zero', () => {
  const repo = tree();
  const home = tree();
  put(repo, 'scripts/no-project-names.ts', readFileSync(new URL('./no-project-names.ts', import.meta.url), 'utf8'));
  put(repo, 'site/a.ts', 'export const a = 1;\n');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['add', 'site/a.ts', 'scripts/no-project-names.ts'], { cwd: repo });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, WIDEAWAKE_PRIVATE_WORDS: join(tree(), 'nope.txt') };
  const out = spawnSync('node', ['scripts/no-project-names.ts'], { cwd: repo, env, encoding: 'utf8' });
  expect(out.status).not.toBe(0);
  expect(out.stdout).not.toContain('names were not checked');
});
test('a call with no words argument loads the words with loadPrivateWords', () => {
  const dir = tree();
  put(dir, 'list.txt', 'Zorbax\n');
  const before = process.env.WIDEAWAKE_PRIVATE_WORDS;
  process.env.WIDEAWAKE_PRIVATE_WORDS = join(dir, 'list.txt');
  try {
    expect(findProjectNames([{ path: 'site/a.ts', text: 'let x = "zorbax"' }])).toEqual([{ path: 'site/a.ts', line: 1, word: 'zorbax' }]);
  } finally {
    if (before === undefined) delete process.env.WIDEAWAKE_PRIVATE_WORDS;
    else process.env.WIDEAWAKE_PRIVATE_WORDS = before;
  }
});
test('loadPrivateWords refuses a linked adapters/x', () => {
  const root = tree();
  const elsewhere = tree();
  put(elsewhere, 'names.txt', 'Marlo\n');
  mkdirSync(join(root, 'adapters'));
  symlinkSync(elsewhere, join(root, 'adapters/x'));
  expect(() => loadPrivateWords(root, {}, tree())).toThrow(/link/);
});
test('loadPrivateWords with no list anywhere returns nothing, and the script says so and exits 0', () => {
  const root = tree();
  expect(loadPrivateWords(root, {}, tree())).toEqual({ words: [], from: [] });
});

test('run as a script with no private word list: prints the one line and exits 0', () => {
  const repo = tree();
  const home = tree();
  put(repo, 'scripts/no-project-names.ts', readFileSync(new URL('./no-project-names.ts', import.meta.url), 'utf8'));
  put(repo, 'site/a.ts', 'export const a = 1;\n');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['add', 'site/a.ts', 'scripts/no-project-names.ts'], { cwd: repo });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  delete env.WIDEAWAKE_PRIVATE_WORDS;
  const out = spawnSync('node', ['scripts/no-project-names.ts'], { cwd: repo, env, encoding: 'utf8' });
  expect(out.stdout).toBe('no private word list: names were not checked\n');
  expect(out.status).toBe(0);
});

test('no source line of no-project-names.ts holds a word from the private list', () => {
  const source = readFileSync(new URL('./no-project-names.ts', import.meta.url), 'utf8').toLowerCase();
  const adapters = new URL('../adapters/', import.meta.url);
  const listed: string[] = [];
  // There may be no adapters folder.
  for (const d of existsSync(adapters) ? readdirSync(adapters, { withFileTypes: true }) : []) {
    if (!d.isDirectory()) continue;
    let text = '';
    try {
      text = readFileSync(new URL(`${d.name}/names.txt`, adapters), 'utf8');
    } catch {
      continue;
    }
    for (const raw of text.split('\n')) {
      const line = raw.trim().toLowerCase();
      if (line && !line.startsWith('#')) listed.push(line);
    }
  }
  const held = listed.filter((w) => source.includes(w)).length;
  expect(held).toBe(0);
});
