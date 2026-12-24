import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateDisplay, type Display } from '../format/display.ts';
import { exampleDisplay } from '../format/example-display.ts';
import { buildDisplay, runBuild } from './build.ts';
import { runAllowance } from './allowance.ts';
import { fakeBin, runZsh, testCopy } from './courier/harness.ts';
import { mapStatus, type StatusRecord } from '../examples/adapters/tea-stand/map.ts';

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
const NOW = new Date('2026-12-02T09:00:00Z');

const git = (repo: string, ...args: string[]) =>
  execFileSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], {
    env: { PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
  });

function makeRepo(committed: string, working?: string): string {
  const repo = mkdtempSync(join(tmpdir(), 'wideawake-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  mkdirSync(join(repo, 'docs', 'product'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'product', 'status.json'), committed);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'status');
  if (working !== undefined) writeFileSync(join(repo, 'docs', 'product', 'status.json'), working);
  return repo;
}

let spool: string;
let projects: string;
beforeEach(() => {
  spool = mkdtempSync(join(tmpdir(), 'wideawake-spool-'));
  projects = mkdtempSync(join(tmpdir(), 'wideawake-projects-'));
  process.env['WIDEAWAKE_SPOOL'] = spool;
});
afterEach(() => {
  delete process.env['WIDEAWAKE_SPOOL'];
});

const opts = (repo: string) => ({ project: adapterName, repo, now: NOW, projectsDir: projects });

test('reads the main branch, not the working tree', async () => {
  const other = fixtureText.replace(/"question": "[^"]*"/, '"question": "Working tree only"');
  const repo = makeRepo(fixtureText, other);
  const out = await runBuild(opts(repo));
  expect('sha256' in out).toBe(true);
  const written = readFileSync(join(spool, 'display.json'), 'utf8');
  expect(written).not.toContain('Working tree only');
  expect(written).toContain('Which tea first?');
});

test('two runs with the same --now give the same sha256 and the written file passes validateDisplay', async () => {
  const repo = makeRepo(fixtureText);
  const a = await runBuild(opts(repo));
  const b = await runBuild(opts(repo));
  expect(a).toEqual(b);
  expect('sha256' in a).toBe(true);
  const text = readFileSync(join(spool, 'display.json'), 'utf8');
  expect(validateDisplay(JSON.parse(text)).ok).toBe(true);
  expect(text).toBe(JSON.stringify(JSON.parse(text)));
  expect(existsSync(join(spool, 'news.json'))).toBe(true);
});

test('a phone number in the records gives findings and writes nothing', async () => {
  const bad = fixtureText.replace(/"question": "[^"]*"/, '"question": "Call 416 555 0187"');
  const repo = makeRepo(bad);
  const out = await runBuild(opts(repo));
  expect('findings' in out && out.findings.length > 0).toBe(true);
  expect(existsSync(join(spool, 'display.json'))).toBe(false);
  expect(existsSync(join(spool, 'news.json'))).toBe(false);
});

test('news lines land in their group, and an unknown group falls to the loose group', async () => {
  const repo = makeRepo(fixtureText);
  await runBuild(opts(repo));
  const file = JSON.parse(readFileSync(join(spool, 'news.json'), 'utf8'));
  file.lines.push({ group: 'no-such-group', day: '2026-12-01', text: 'Odd line.' });
  writeFileSync(join(spool, 'news.json'), JSON.stringify(file));
  const out = await runBuild(opts(repo));
  expect('sha256' in out).toBe(true);
  const display = JSON.parse(readFileSync(join(spool, 'display.json'), 'utf8'));
  const loose = display.groups.find((g: { id: string }) => g.id === 'loose');
  expect(loose.news.map((n: { text: string }) => n.text)).toContain('Odd line.');
});

test('a news.json that does not parse stops the build and is left as it was', async () => {
  const repo = makeRepo(fixtureText);
  writeFileSync(join(spool, 'news.json'), '{ not json');
  const out = await runBuild(opts(repo));
  expect('error' in out && out.error.includes('news.json')).toBe(true);
  expect(readFileSync(join(spool, 'news.json'), 'utf8')).toBe('{ not json');
  expect(existsSync(join(spool, 'display.json'))).toBe(false);
});

test.each([
  ['lines is not an array', { snapshot: null, lines: 'x' }],
  ['snapshot is a string', { snapshot: 'x', lines: [] }],
  ['a line lacks its text', { snapshot: null, lines: [{ group: 'a', day: '2026-12-01' }] }],
])('a news.json with the wrong shape (%s) stops the build and is not overwritten', async (_name, shape) => {
  const repo = makeRepo(fixtureText);
  const text = JSON.stringify(shape);
  writeFileSync(join(spool, 'news.json'), text);
  const out = await runBuild(opts(repo));
  expect('error' in out && out.error.includes('news.json')).toBe(true);
  expect(readFileSync(join(spool, 'news.json'), 'utf8')).toBe(text);
  expect(existsSync(join(spool, 'display.json'))).toBe(false);
});

test('usage that cannot be read gives usage: null', async () => {
  const repo = makeRepo(fixtureText);
  const notADir = join(projects, 'file');
  writeFileSync(notADir, 'x');
  const out = await runBuild({ ...opts(repo), projectsDir: notADir });
  expect('sha256' in out).toBe(true);
  expect(JSON.parse(readFileSync(join(spool, 'display.json'), 'utf8')).usage).toBeNull();
});

// What an adapter's build says beside its list, for the person who runs the build. A made-up adapter of its own each
// time, built from no repository.
async function withNotes<T>(notes: unknown, run: (o: ReturnType<typeof opts>) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'wideawake-noting-'));
  mkdirSync(join(dir, 'noting'));
  const display = { ...exampleDisplay, project: { ...exampleDisplay.project, id: 'noting' }, heavy: undefined };
  writeFileSync(join(dir, 'noting', 'index.ts'), `export const timeZone = 'UTC';\nexport const build = () => ({ display: ${JSON.stringify(display)}, notes: ${JSON.stringify(notes)} });\n`);
  process.env['WIDEAWAKE_ADAPTERS'] = dir;
  try {
    return await run({ ...opts('/made-up/repo'), project: 'noting' });
  } finally {
    process.env['WIDEAWAKE_ADAPTERS'] = adaptersDir;
  }
}
const notesOf = (out: object): unknown => (out as { said?: unknown }).said;

test("a build carries the adapter's notes, and puts none of them in the list", async () => {
  const notes = ['one: left out: made up', 'two: left out: made up'];
  const built = await withNotes(notes, buildDisplay);
  expect(notesOf(built)).toEqual(notes);
  const out = await withNotes(notes, runBuild);
  expect('sha256' in out).toBe(true);
  expect(notesOf(out)).toEqual(notes);
  expect(readFileSync(join(spool, 'display.json'), 'utf8')).not.toContain('left out: made up');
});

test.each<[string, unknown]>([
  ['that are no list', 'one line'],
  ['that are an object', { length: 1, 0: 'one line' }],
  ['that are null', null],
  ['of which none is a text', [5, null, {}, ['a']]],
])('notes %s count as none, and are no fault', async (_name, notes) => {
  const out = await withNotes(notes, runBuild);
  expect('sha256' in out).toBe(true);
  expect(notesOf(out) ?? []).toEqual([]);
});

test('of the notes, the entries that are texts are kept, each made visible on one line', async () => {
  const hostile = `a${String.fromCharCode(0x1b)}[2Jb\nc${String.fromCharCode(0x2028)}d${String.fromCharCode(0x202e)}e`;
  const out = await withNotes([5, 'plain', null, hostile], runBuild);
  expect(notesOf(out)).toEqual(['plain', 'a\\u{1b}[2Jb\\u{a}c\\u{2028}d\\u{202e}e']);
});

// What a build gives may be anything: its adapter is another project's code.
const NO_DISPLAY = "the adapter's build must return { display }, and not a promise; nothing was written";
const NOT_JSON = "the adapter's display holds a value that JSON cannot hold; nothing was written";
const NO_NEWS = "the adapter's news is not in the expected shape; nothing was written";
async function withBuild<T>(source: string, run: (o: Parameters<typeof runBuild>[0]) => Promise<T>): Promise<T> {
  const folder = mkdtempSync(join(tmpdir(), 'wideawake-adapters-'));
  mkdirSync(join(folder, 'made-up'));
  writeFileSync(join(folder, 'made-up', 'index.ts'), `export const timeZone = 'UTC';\n${source}\n`);
  process.env['WIDEAWAKE_ADAPTERS'] = folder;
  try {
    return await run({ ...opts('/made/up/repo'), project: 'made-up' });
  } finally {
    process.env['WIDEAWAKE_ADAPTERS'] = adaptersDir;
  }
}
test.each<[string, string, string]>([
  ['null', '() => null', NO_DISPLAY],
  ['nothing', '() => {}', NO_DISPLAY],
  ['a text', "() => 'made up'", NO_DISPLAY],
  ['a promise', 'async () => ({ display: {} })', NO_DISPLAY],
  ['a promise that fails', "async () => { throw new Error('made up'); }", NO_DISPLAY],
  ['no display', '() => ({})', NO_DISPLAY],
  ['a promise as its display', "() => ({ display: Promise.reject(new Error('made up')) })", NO_DISPLAY],
  ['a function as its display', '() => ({ display: () => 1 })', NO_DISPLAY],
  ['a number JSON does not have', '() => ({ display: { format: 2n } })', NOT_JSON],
  ['a display that holds itself', '() => { const display = {}; display.display = display; return { display }; }', NOT_JSON],
  ['a display that throws as it is written', "() => ({ display: { toJSON() { throw new Error('made up'); } } })", NOT_JSON],
])('a build that gives %s is refused in one line, and nothing is written', async (_name, source, error) => {
  writeFileSync(join(spool, 'display.json'), 'before');
  expect(await withBuild(`export const build = ${source};`, buildDisplay)).toEqual({ error });
  expect(await withBuild(`export const build = ${source};`, runBuild)).toEqual({ error });
  expect(readFileSync(join(spool, 'display.json'), 'utf8')).toBe('before');
  expect(existsSync(join(spool, 'news.json'))).toBe(false);
});

// A rejection that nobody takes ends the process, with the adapter's own words. Vitest fails a run that has one.
const FAILS = "Promise.reject(new Error('made up'))";
const GOOD = `const good = ${JSON.stringify(exampleDisplay)};`;
test.each<[string, string, string | RegExp]>([
  ['a promise that fails among its items', `() => ({ display: { ...good, items: [${FAILS}] } })`, /^display refused \(422\): /],
  ['a promise that fails as its items', `() => ({ display: { ...good, items: ${FAILS} } })`, /^display refused \(422\): /],
  ['a promise that fails as its news', `() => ({ display: good, news: ${FAILS} })`, NO_NEWS],
  ['a promise that fails inside its news', `() => ({ display: good, news: { snapshot: null, lines: [${FAILS}] } })`, NO_NEWS],
  ['news that throws as it is read', "() => ({ display: good, get news() { throw new Error('made up'); } })", "could not read the project's records: Error"],
])('a build that gives %s ends in one line, and nothing is written', async (_name, source, says) => {
  writeFileSync(join(spool, 'display.json'), 'before');
  const out = (await withBuild(`${GOOD}\nexport const build = ${source};`, runBuild)) as { error: string };
  expect(out).toEqual({ error: typeof says === 'string' ? says : (expect.stringMatching(says) as string) });
  expect(JSON.stringify(await withBuild(`${GOOD}\nexport const build = ${source};`, buildDisplay))).not.toContain('made up');
  expect(readFileSync(join(spool, 'display.json'), 'utf8')).toBe('before');
  expect(existsSync(join(spool, 'news.json'))).toBe(false);
});

test.each(['null', 'undefined', "'made up'"])('a build that throws %s and no error ends in one line', async (thrown) => {
  expect(await withBuild(`export const build = () => { throw ${thrown}; };`, runBuild)).toEqual({ error: "could not read the project's records: unknown" });
});

test('approvals without a list of them are a fault of the adapter, and the display is not blamed', async () => {
  const source = `${GOOD}\nexport const build = () => ({ display: good });\nexport const HEAVY_ACTIONS = [];\nexport const heavy = async () => ({ leaveOut: new Set() });`;
  expect(await withBuild(source, runBuild)).toEqual({ error: "could not read the project's records: TypeError" });
});

// The courier is stricter than the site at three numbers, and its reader drops one U+FEFF from the start of a text.
// A made-up adapter gives the display these rows need.
async function buildOf(display: Display, notes?: string[]) {
  const folder = mkdtempSync(join(tmpdir(), 'wideawake-adapters-'));
  mkdirSync(join(folder, 'made-up'));
  writeFileSync(join(folder, 'made-up', 'index.ts'), `export const timeZone = 'UTC';\nexport const build = () => (${JSON.stringify({ display, notes })});\n`);
  process.env['WIDEAWAKE_ADAPTERS'] = folder;
  try {
    return await runBuild({ ...opts('/made/up/repo'), project: 'made-up' });
  } finally {
    process.env['WIDEAWAKE_ADAPTERS'] = adaptersDir;
  }
}

function courierVerdict(display: Display): string {
  const dir = mkdtempSync(join(tmpdir(), 'wideawake-bounds-'));
  mkdirSync(join(dir, 'home'));
  writeFileSync(join(dir, 'display.json'), JSON.stringify(display));
  const copy = testCopy(join(root, 'mac', 'courier', 'courier'), join(dir, 'bin'));
  const r = runZsh(copy, ['--check', join(dir, 'display.json'), '--kind', 'display'], { path: fakeBin(dir, {}), home: join(dir, 'home'), cwd: dir });
  return `${r.code} ${r.out.trimEnd()}`;
}

const made = (change: (d: Display) => void): Display => {
  const d = structuredClone(exampleDisplay);
  d.usage!.allowance = { usedPercent: 41.5, at: '2026-12-02T08:00:00Z' };
  change(d);
  return d;
};
const writtenNow = () => (existsSync(join(spool, 'display.json')) ? readFileSync(join(spool, 'display.json'), 'utf8') : null);
const WHOLE = 'must be a whole number from 0 to 9999';

test.each([
  ['order', (d: Display) => { d.items[0]!.order = 9999; }],
  ['waiting', (d: Display) => { d.items[0]!.waiting = 9999; }],
  ['usedPercent', (d: Display) => { d.usage!.allowance!.usedPercent = 999.9; }],
  ['usedPercent with two places', (d: Display) => { d.usage!.allowance!.usedPercent = 999.99; }],
])('%s at its highest is written, and the courier takes it', async (_name, change) => {
  const d = made(change);
  expect(await buildOf(d)).toEqual({ sha256: expect.any(String) as string, path: join(spool, 'display.json') });
  expect(courierVerdict(d)).toBe('0 ok');
});

test.each([
  ['order one beyond', (d: Display) => { d.items[0]!.order = 10_000; }, `items[0].order: ${WHOLE}`, 'items[0].order'],
  ['waiting one beyond', (d: Display) => { d.items[1]!.waiting = 10_000; }, `items[1].waiting: ${WHOLE}`, 'items[1].waiting'],
  ['a broken waiting', (d: Display) => { d.items[0]!.waiting = 2.5; }, `items[0].waiting: ${WHOLE}`, 'items[0].waiting'],
  ['usedPercent one beyond', (d: Display) => { d.usage!.allowance!.usedPercent = 1000; }, 'usage.allowance.usedPercent: must be below 1000', 'usage.allowance.usedPercent'],
  ['usedPercent with a third place', (d: Display) => { d.usage!.allowance!.usedPercent = 41.2025550143; }, 'usage.allowance.usedPercent: must have at most two decimal places', 'usage.allowance.usedPercent'],
])('%s: nothing is written, the place is named, and the courier refuses it too', async (_name, change, says, place) => {
  writeFileSync(join(spool, 'display.json'), 'before');
  const d = made(change);
  expect(await buildOf(d)).toEqual({ error: `display refused (422): ${says}` });
  expect(writtenNow()).toBe('before');
  expect(existsSync(join(spool, 'news.json'))).toBe(false);
  expect(courierVerdict(d)).toBe(`1 refused ${place} shape`);
});

test('every place out of bounds is named', async () => {
  const d = made((x) => {
    x.items[0]!.order = 1.5;
    x.items[1]!.order = 10_000;
    x.items[1]!.waiting = 10_000;
    x.usage!.allowance!.usedPercent = 1000;
  });
  expect(await buildOf(d)).toEqual({
    error: `display refused (422): items[0].order: ${WHOLE}; items[1].order: ${WHOLE}; items[1].waiting: ${WHOLE}; usage.allowance.usedPercent: must be below 1000`,
  });
  expect(writtenNow()).toBeNull();
});

test('a display the format refuses keeps its own message', async () => {
  const d = made((x) => {
    x.items[0]!.order = -1;
    x.items[1]!.order = 10_000;
  });
  expect(await buildOf(d)).toEqual({ error: 'display refused (422): items[0].order: must not be negative' });
});

const STARTS = 'begins with an invisible character (U+FEFF).';

test('a text that begins with U+FEFF is written and named by its place, never by its words', async () => {
  // Format 2, for a plan with a line under Later.
  const d = mapStatus(JSON.parse(fixtureText) as StatusRecord, { commit: 'a'.repeat(40), at: NOW.toISOString() });
  d.items[0]!.fields[0]!.text = '\uFEFFZebra crossing?';
  d.plan!.later = ['\uFEFFQuokka stand'];
  d.groups[0]!.news = [{ day: '2026-12-01', text: '\uFEFFWalrus news' }];
  const out = await buildOf(d);
  expect(out).toEqual({
    sha256: expect.any(String) as string,
    path: join(spool, 'display.json'),
    notes: [
      `groups[0].news[0].text ${STARTS}`,
      `items[0].fields[0].text ${STARTS} An answer to this item will be refused until that character is out of the record.`,
      `plan.later[0] ${STARTS}`,
    ],
  });
  expect(JSON.stringify(out)).not.toMatch(/Zebra|Quokka|Walrus/);
  expect(JSON.parse(writtenNow()!).items[0].fields[0].text).toBe('\uFEFFZebra crossing?');
});

test("the build's own lines and the adapter's stay apart: only the first may reach a log", async () => {
  const d = made((x) => { x.items[0]!.fields[0]!.text = '\uFEFFZebra crossing?'; });
  const out = await buildOf(d, ['one: left out: Quokka stand']);
  expect(out).toEqual({
    sha256: expect.any(String) as string,
    path: join(spool, 'display.json'),
    notes: [`items[0].fields[0].text ${STARTS} An answer to this item will be refused until that character is out of the record.`],
    said: ['one: left out: Quokka stand'],
  });
});

test('U+FEFF in the middle of a text says nothing', async () => {
  const d = made((x) => { x.items[0]!.fields[0]!.text = 'Zebra\uFEFF crossing?'; });
  expect(await buildOf(d)).toEqual({ sha256: expect.any(String) as string, path: join(spool, 'display.json') });
});
