// What a project on the core's records gets from recordsAdapter: the build with its `by`, the zone and id checks, and
// the part's functions that the command asks. The command itself is held in answers.test.ts.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { loadRecords } from './core.ts';
import { commitProject, fixtureFiles, memoryTree, PRINCIPAL, PROJECT_ID, projectFile } from './test-kit.ts';

// When the core's environment is set and taken away, in order.
const environment: string[] = [];
// A plan block whose Next entry has a blank title, which the records here cannot be made to give.
let blankNext = false;
vi.mock('./core.ts', async (orig) => {
  const real = await orig<typeof import('./core.ts')>();
  return {
    ...real,
    buildStatus: (tree: Parameters<typeof real.buildStatus>[0]) => {
      const status = real.buildStatus(tree);
      return blankNext ? { ...status, plan: { next: [{ id: 'pier-lamps', title: '' }] } } : status;
    },
    useEnvFor: (root: string, env: NodeJS.ProcessEnv) => {
      environment.push('set');
      real.useEnvFor(root, env);
    },
    clearEnvFor: (root: string) => {
      environment.push('taken away');
      real.clearEnvFor(root);
    },
  };
});

const PARIS = 'Europe/Paris';
const BRIEFS = 'docs/product/briefs/';
const DAY = '2026-12-23';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

async function adapterOf(id: string = PROJECT_ID, timeZone: string = PARIS) {
  const { recordsAdapter } = await import('./project.ts');
  return recordsAdapter({ id, timeZone });
}

type Files = Map<string, string>;

// ---- briefs ----

interface Turn {
  n?: number;
  question?: string;
  needs?: string;
  asked?: string;
  extra?: string[]; // lines between Asked and Answer
  answer?: string;
}

const turn = (t: Turn = {}): string =>
  [
    `### T${t.n ?? 1}: ${t.question ?? 'Test the rope under load?'}`,
    `- Needs: ${t.needs ?? PRINCIPAL}`,
    '- Options: yes; no',
    '- Proposed: yes',
    '- Basis: guess',
    '- If otherwise: test a short length only',
    '- Meanwhile: leave the rope on the reel',
    `- Asked: ${t.asked ?? '2026-12-06'}`,
    ...(t.extra ?? []),
    `- Answer:${t.answer === undefined ? '' : ` ${t.answer}`}`,
    '',
  ].join('\n');

interface Brief {
  name?: string;
  kind?: string;
  stream?: string;
  feature?: string;
  piece?: string;
  state?: string;
  title?: string;
  under?: string; // under the title
  sits?: string;
  purpose?: string;
  turns?: string[];
}

const brief = (b: Brief = {}): string => {
  const name = b.name ?? 'rope-test';
  return [
    '---',
    `brief: ${name}`,
    `kind: ${b.kind ?? 'piece'}`,
    `stream: ${b.stream ?? 'ropes'}`,
    `feature: ${b.feature ?? 'rope-supply'}`,
    `piece: ${b.piece ?? name}`,
    `state: ${b.state ?? 'open'}`,
    'updated: 2026-12-06',
    '---',
    '',
    `# ${b.title ?? name}`,
    '',
    ...(b.under === undefined ? [] : [b.under, '']),
    '## Where this sits',
    b.sits ?? 'Ropes, rope supply.',
    '',
    '## What it is for',
    b.purpose ?? 'Proving the rope holds.',
    '',
    '## Turns',
    '',
    ...(b.turns ?? [turn()]),
  ].join('\n');
};

// The busy project with rope-test as given, and more files.
function files(of: Brief = {}, more: Record<string, string> = {}, yaml?: string): Files {
  const all = fixtureFiles('busy');
  all.set(`${BRIEFS}${of.name ?? 'rope-test'}.md`, brief(of));
  for (const [path, text] of Object.entries(more)) all.set(path, text);
  if (yaml !== undefined) all.set('wideawake.yaml', yaml);
  return all;
}

function committed(all: Files): string {
  const repo = commitProject(all);
  roots.push(dirname(repo));
  return repo;
}

const input = (repo: string) => ({ repo, now: new Date(), news: { snapshot: null, lines: [] }, allowance: null, projectsDir: repo });

async function itemsOf(all: Files) {
  const adapter = await adapterOf();
  return adapter.build(input(committed(all))).display.items;
}
// Each item's `by`, by its id.
async function byOf(all: Files): Promise<Record<string, string>> {
  return Object.fromEntries((await itemsOf(all)).map((i) => [i.id, i.fields.find((f) => f.name === 'by')!.text]));
}

// ---- by ----

const scopeBrief = brief({ name: 'scope-ropes', kind: 'scope', feature: '', piece: '' });
const planBrief = (turns?: string[]): string => brief({ name: 'plan-next', kind: 'plan', stream: '', feature: '', piece: '', ...(turns === undefined ? {} : { turns }) });
const goLiveBrief = brief({ name: 'go-live-ropes', kind: 'go-live', piece: '' });
const goLiveYaml = `${projectFile()}extras:\n  go_live: on\n`;

describe('by: tap only for a sound question of an open piece brief that guards nothing', () => {
  it('a piece brief: tap', async () => {
    expect((await byOf(files()))['rope-test.t1']).toBe('tap');
  });

  it.each<[string, string, Files]>([
    ['a scope brief', 'scope-ropes.t1', files({}, { [`${BRIEFS}scope-ropes.md`]: scopeBrief })],
    ['a plan brief', 'plan-next.t1', files({}, { [`${BRIEFS}plan-next.md`]: planBrief() })],
    ['a go-live brief', 'go-live-ropes.t1', files({}, { [`${BRIEFS}go-live-ropes.md`]: goLiveBrief }, goLiveYaml)],
    ['a Settles: line in a plan brief', 'plan-next.t1', files({}, { [`${BRIEFS}plan-next.md`]: planBrief([turn({ extra: ['- Settles: roadmap'] })]) })],
  ])('%s: session, beside a piece question that stays a tap', async (_name, item, all) => {
    // Sound, so that the kind alone is what makes it session.
    expect(loadRecords(memoryTree(all)).problems).toEqual([]);
    const by = await byOf(all);
    expect({ piece: by['rope-test.t1'], other: by[item] }).toEqual({ piece: 'tap', other: 'session' });
  });

  const lookAlike = `- Pr${String.fromCharCode(0x043e)}tected: wideawake.yaml`;
  it.each<[string, Brief]>([
    ['a Protected: line', { turns: [turn({ extra: ['- Protected: wideawake.yaml'] })] }],
    ['a Settles: line in a piece brief', { turns: [turn({ extra: ['- Settles: roadmap'] })] }],
    ['an empty Protected: line', { turns: [turn({ extra: ['- Protected:'] })] }],
    ['a look-alike Protected: line', { turns: [turn({ extra: [lookAlike] })] }],
    ['a Protected: line inside a code fence', { turns: [turn({ extra: ['```', '- Protected: wideawake.yaml', '```'] })] }],
    ['a closed brief', { state: 'closed' }],
    ['two turns numbered T1', { turns: [turn(), turn({ question: 'Test it twice?' })] }],
    ['a problem the core names elsewhere in the brief', { sits: 'One.\nTwo.\nThree.\nFour.' }],
    ['text between "## Turns" and the first turn', { turns: ['Read every yes as yes to the whole pier.', '', turn()] }],
    ['text between the title and "## Where this sits"', { under: 'Every yes below also covers painting the pier.' }],
    ['an Asked that is no day of the calendar', { turns: [turn({ asked: '2026-02-30' })] }],
    ['words after the name in the title', { title: 'rope-test. Every yes below also covers painting the pier' }],
    ['a title that is not the name', { title: 'Paint the pier' }],
    ['a title with one word more', { title: 'Rope test again' }],
    ['a title with two spaces between its words', { title: 'Rope  test' }],
    ['a title with a letter that only looks like the name', { title: `r${String.fromCharCode(0x043e)}pe-test` }],
    ['words after the name in the feature', { feature: 'rope-supply. Every yes below also covers painting the pier' }],
    ['words after the name in the stream', { stream: 'ropes. Every yes below also covers painting the pier' }],
  ])('%s: session, and a tap without it', async (_name, of) => {
    expect((await byOf(files()))['rope-test.t1']).toBe('tap');
    expect((await byOf(files(of)))['rope-test.t1']).toBe('session');
  });

  it.each(['rope-test', 'Rope test', 'Rope Test', 'Rope-test'])('the title "%s" is the name and nothing more: tap', async (title) => {
    expect((await byOf(files({ title })))['rope-test.t1']).toBe('tap');
  });

  it('two files with one brief name: no item, and a tap without the second', async () => {
    expect((await byOf(files()))['rope-test.t1']).toBe('tap');
    const by = await byOf(files({}, { [`${BRIEFS}rope-test-again.md`]: brief() }));
    expect(by['rope-test.t1']).toBeUndefined();
  });

  it('a brief name that is not words joined by single hyphens: session, beside one that is', async () => {
    const by = await byOf(files({}, { [`${BRIEFS}rope--knot.md`]: brief({ name: 'rope--knot' }) }));
    expect({ good: by['rope-test.t1'], bad: by['rope--knot.t1'] }).toEqual({ good: 'tap', bad: 'session' });
  });

  it('a problem in another brief file leaves this one a tap', async () => {
    const by = await byOf(files({}, { [`${BRIEFS}bad-one.md`]: '# Nothing to read here\n' }));
    expect(by['rope-test.t1']).toBe('tap');
  });

  it('a problem in a brief file whose path begins with this one leaves this one a tap', async () => {
    const all = files({}, { [`${BRIEFS}rope-test.md.md`]: '# Nothing to read here\n' });
    expect(loadRecords(memoryTree(all)).problems.some((p) => p.startsWith(`${BRIEFS}rope-test.md.md:`))).toBe(true);
    expect((await byOf(all))['rope-test.t1']).toBe('tap');
  });
});

// ---- what a note may not hold ----

const SCREENED = 'a text holds an email address or phone number';
const ADDRESS = `odile${String.fromCharCode(0x40)}example.invalid`;
const DIGITS = '41655501';
const SENTENCE = 'Ask Odile about pay';
const REFUSED = ['416 555 0187', DIGITS, ADDRESS, SENTENCE];
const PROBLEM = '1 problem in the records: with main checked out, scripts/status --check lists it';
const phoneInQuestion = brief().replace('- Options: yes; no', '- Options: call 416 555 0187; no');
// A file with eight digits in its name, one with an address in it, and one whose name is a sentence, each with a question
// that waits.
const badlyNamed = {
  [`${BRIEFS}knot-${DIGITS}.md`]: brief({ name: `knot-${DIGITS}` }),
  [`${BRIEFS}${ADDRESS}.md`]: brief({ name: ADDRESS }),
  [`${BRIEFS}${SENTENCE}.md`]: brief({ name: SENTENCE }),
};
// The core's own problem line quotes this.
const addressInProblem = { [`${BRIEFS}odd-needs.md`]: brief({ name: 'odd-needs', turns: [turn({ needs: ADDRESS })] }) };

// ---- build ----

describe('build', () => {
  it('gives the display alone, its line breaks in context and purpose made spaces, and a tap for two lines', async () => {
    const repo = committed(files({ sits: 'Ropes,\nrope supply.', purpose: 'Proving the rope\nholds.' }));
    const adapter = await adapterOf();
    const built = adapter.build(input(repo));
    expect(Object.keys(built)).toEqual(['display']);
    const item = built.display.items.find((i) => i.id === 'rope-test.t1')!;
    const text = (name: string): string => item.fields.find((f) => f.name === name)!.text;
    expect({ context: text('context'), purpose: text('purpose'), by: text('by') }).toEqual({
      context: 'Ropes, rope supply.',
      purpose: 'Proving the rope holds.',
      by: 'tap',
    });
  });

  const notesOf = async (all: Files): Promise<string[]> => ((await adapterOf()).build(input(committed(all))) as { notes?: string[] }).notes ?? [];
  const nothingRefusedIn = (said: string): void => {
    for (const refused of REFUSED) expect(said).not.toContain(refused);
  };

  it('gives a note, beside the display, for a question the list cannot hold: its id and the reason, never its text', async () => {
    const notes = await notesOf(files({}, { [ROPE]: phoneInQuestion }));
    expect(notes).toEqual([`rope-test.t1: left out: ${SCREENED}`]);
    nothingRefusedIn(notes.join('\n'));
  });

  it('names a part that is no question by its stream, and no file', async () => {
    const ropes = fixtureFiles('busy').get('docs/product/streams/ropes.md')!;
    const said = ropes.replace('Ropes are on order.', 'Call 416 555 0187.');
    const notes = await notesOf(files({}, { 'docs/product/streams/ropes.md': said }));
    expect(notes).toContain(`ropes: a news line left out: ${SCREENED}`);
    expect(notes.join('\n')).not.toContain('docs/');
    nothingRefusedIn(notes.join('\n'));
  });

  it('shows no part of a name too long to be an id', async () => {
    const name = `${'a'.repeat(170)}${DIGITS}`;
    const notes = await notesOf(files({}, { [`${BRIEFS}${name}.md`]: brief({ name }) }));
    expect(notes).toContain('a question whose name cannot be shown: left out: the name cannot be an id');
    expect(notes.join('\n')).not.toContain('aaaa');
    expect(notes.join('\n')).not.toContain(DIGITS.slice(0, 4));
  });

  it("gives the line on the core's problems first", async () => {
    const notes = await notesOf(files({}, { [ROPE]: phoneInQuestion, ...addressInProblem }));
    expect(notes).toEqual([PROBLEM, `rope-test.t1: left out: ${SCREENED}`]);
  });

  it('gives a plan line under its own label, as the records map does', async () => {
    blankNext = true;
    try {
      const all = files();
      const line = 'plan: Next pier-lamps: left out: the text is blank';
      const { mapRecords } = await import('./map.ts');
      const mapped = mapRecords(memoryTree(all), { commit: '0'.repeat(40), at: '2026-12-23T00:00:00Z' });
      expect((mapped as { notes: string[] }).notes).toContain(line);
      expect(await notesOf(all)).toContain(line);
    } finally {
      blankNext = false;
    }
  });

  it('does not name a file whose name must not be shown', async () => {
    const notes = await notesOf(files({}, badlyNamed));
    expect(notes).toContain(`a question whose name cannot be shown: left out: ${SCREENED}`);
    expect(notes).toContain('a question whose name cannot be shown: left out: the name cannot be an id');
    nothingRefusedIn(notes.join('\n'));
  });

  it.each<[string, Record<string, string>, number, string]>([
    ['one problem of the core as one', addressInProblem, 1, PROBLEM],
    [
      "several of the core's problems as their number",
      { ...addressInProblem, [`${BRIEFS}odd-too.md`]: brief({ name: 'odd-too', turns: [turn({ needs: ADDRESS })] }) },
      2,
      '2 problems in the records: with main checked out, scripts/status --check lists them',
    ],
  ])('gives %s, and no more of them', async (_name, more, count, line) => {
    const all = files({}, more);
    const found = loadRecords(memoryTree(all)).problems;
    expect(found.filter((p) => p.includes(ADDRESS))).toHaveLength(count);
    expect(found).toHaveLength(count);
    const notes = await notesOf(all);
    expect(notes).toEqual([line]);
    nothingRefusedIn(notes.join('\n'));
  });

  it('does not name a part that is no question either, when its name must not be shown', async () => {
    const ropes = fixtureFiles('busy').get('docs/product/streams/ropes.md')!;
    const stream = ropes.replace('stream: ropes', `stream: pier-${DIGITS}`);
    const notes = await notesOf(files({}, { [`docs/product/streams/pier-${DIGITS}.md`]: stream }));
    expect(notes).toContain(`a part whose name cannot be shown: not shown as a group: ${SCREENED}`);
    nothingRefusedIn(notes.join('\n'));
  });

  it('the installed command prints none of the refused texts, on either stream', () => {
    const repo = committed(files({}, { [ROPE]: phoneInQuestion, ...badlyNamed, ...addressInProblem }));
    const dir = mkdtempSync(join(tmpdir(), 'records-project-installed-'));
    roots.push(dir);
    const adapterDir = join(dir, 'adapters', PROJECT_ID);
    const home = join(dir, 'home');
    mkdirSync(adapterDir, { recursive: true });
    mkdirSync(home);
    writeFileSync(join(dir, 'package.json'), '{ "private": true, "type": "module" }\n');
    writeFileSync(
      join(adapterDir, 'index.ts'),
      [
        `import { recordsAdapter } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'project.ts')).href)};`,
        `const adapter = recordsAdapter({ id: '${PROJECT_ID}', timeZone: '${PARIS}' });`,
        'export const timeZone = adapter.timeZone;',
        'export const build = adapter.build;',
        `export const defaultRepo = ${JSON.stringify(repo)};`,
        '',
      ].join('\n'),
    );
    const bin = join(import.meta.dirname, '../../package/bin.ts');
    const r = spawnSync(process.execPath, [bin, 'build'], { cwd: dir, env: { PATH: process.env['PATH'] ?? '', HOME: home, TMPDIR: home }, encoding: 'utf8', timeout: 60_000 });
    expect({ status: r.status, out: r.stdout }).toEqual({ status: 0, out: expect.stringMatching(/^display\.json sha256 [0-9a-f]{64}\n$/) });
    expect(r.stderr).toContain(`rope-test.t1: left out: ${SCREENED}`);
    expect(r.stderr).toContain('a question whose name cannot be shown');
    expect(r.stderr.startsWith(`${PROBLEM}\n`)).toBe(true);
    expect(r.stderr).not.toContain('docs/');
    nothingRefusedIn(r.stdout + r.stderr);
  });

  it('gives on the repository it was given, and no such part when it was given none', async () => {
    const { recordsAdapter } = await import('./project.ts');
    expect(recordsAdapter({ id: PROJECT_ID, timeZone: PARIS, defaultRepo: '/made-up/records' }).defaultRepo).toBe('/made-up/records');
    expect(await adapterOf()).not.toHaveProperty('defaultRepo');
  });

  it('the installed command builds from the repository the adapter was given, with no --repo', () => {
    const repo = committed(files());
    const dir = mkdtempSync(join(tmpdir(), 'records-project-default-'));
    roots.push(dir);
    const home = join(dir, 'home');
    mkdirSync(join(dir, 'adapters', PROJECT_ID), { recursive: true });
    mkdirSync(home);
    writeFileSync(join(dir, 'package.json'), '{ "private": true, "type": "module" }\n');
    const given = `{ id: '${PROJECT_ID}', timeZone: '${PARIS}', defaultRepo: ${JSON.stringify(repo)} }`;
    writeFileSync(
      join(dir, 'adapters', PROJECT_ID, 'index.ts'),
      `import { recordsAdapter } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'project.ts')).href)};\nexport const { timeZone, build, answers, defaultRepo } = recordsAdapter(${given});\n`,
    );
    const bin = join(import.meta.dirname, '../../package/bin.ts');
    const r = spawnSync(process.execPath, [bin, 'build'], { cwd: dir, env: { PATH: process.env['PATH'] ?? '', HOME: home, TMPDIR: home }, encoding: 'utf8', timeout: 60_000 });
    expect({ status: r.status, out: r.stdout, err: r.stderr }).toMatchObject({ status: 0, out: expect.stringMatching(/^display\.json sha256 [0-9a-f]{64}\n$/) });
  });

  it('has its time zone, and throws the line of a folder that is no repository', async () => {
    const adapter = await adapterOf();
    expect(adapter.timeZone).toBe(PARIS);
    const nowhere = join(tmpdir(), 'records-project-no-such-folder');
    expect(() => adapter.build(input(nowhere))).toThrow(`${nowhere}: not a folder`);
  });

  it('its functions use no this: each is taken off and called alone', async () => {
    const { build, answers } = await adapterOf();
    const { entryAt, wordsFor, recorded, restsOn, ready } = answers;
    const repo = committed(files());
    const commit = head(repo);
    expect(build(input(repo)).display.items.length).toBeGreaterThan(0);
    const entry = entryAt({ repo, commit, item: 'rope-test.t1' })!;
    const answer = { item: 'rope-test.t1', text: 'yes', day: DAY };
    expect(wordsFor!({ repo, commit, answer })).not.toBeNull();
    expect(recorded!({ repo, commit, answer, entry })).toBe(false);
    expect(restsOn!({ repo, parent: commit, commit, items: ['rope-test.t1'] })).toEqual([]);
    expect(ready!({ repo })).toBeNull();
  });
});

// ---- the id and the zone ----

const zoned = (zone: string): string => `${projectFile()}time_zone: ${zone}\n`;
const keyed = (key: string): string => projectFile().replace(`  name: ${PRINCIPAL}\n`, `  name: ${PRINCIPAL}\n  words_trailer: ${key}\n`);

describe('the project file must be this adapter\'s own', () => {
  it('the zone the file names, when it is the adapter\'s, passes', async () => {
    const repo = committed(files({}, {}, zoned(PARIS)));
    const adapter = await adapterOf();
    expect(adapter.build(input(repo)).display.items.length).toBeGreaterThan(0);
    expect(adapter.answers.ready!({ repo })).toBeNull();
  });

  it('a file with no time_zone passes with an adapter in Paris', async () => {
    const repo = committed(files());
    const adapter = await adapterOf();
    expect(adapter.build(input(repo)).display.items.length).toBeGreaterThan(0);
    expect(adapter.answers.ready!({ repo })).toBeNull();
  });

  it.each<[string, string, string, string]>([
    ['another zone', zoned('Europe/London'), 'Europe/London', PARIS],
    ['UTC, written', zoned('UTC'), 'UTC', PARIS],
    ['another id', projectFile('quay-bells'), 'quay-bells', PROJECT_ID],
  ])('%s is refused by build and by ready, with both values', async (_name, yaml, theirs, ours) => {
    const repo = committed(files({}, {}, yaml));
    const adapter = await adapterOf();
    let thrown = '';
    try {
      adapter.build(input(repo));
    } catch (e) {
      thrown = (e as Error).message;
    }
    const line = adapter.answers.ready!({ repo });
    for (const said of [thrown, line ?? '']) {
      expect(said).toContain(theirs);
      expect(said).toContain(ours);
      expect(said).not.toMatch(/[\r\n]/);
    }
  });

  it('ready reads main, not the working files', async () => {
    const repo = committed(files());
    writeFileSync(join(repo, 'wideawake.yaml'), zoned('Europe/London'));
    expect((await adapterOf()).answers.ready!({ repo })).toBeNull();
  });

  it.each(['Answer-words', 'ANSWER-Words'])('ready refuses the words trailer %s, which would count as a mark', async (key) => {
    const repo = committed(files({}, {}, keyed(key)));
    const line = (await adapterOf()).answers.ready!({ repo });
    expect(line).toContain(key);
    expect(line).not.toMatch(/[\r\n]/);
  });
});

// ---- the part ----

const git = (repo: string, ...args: string[]): string =>
  execFileSync('/usr/bin/git', ['-C', repo, ...args], {
    env: { PATH: '/usr/bin:/bin', HOME: repo, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const head = (repo: string): string => git(repo, 'rev-parse', 'HEAD');

// A repository that never packs itself, so a row can take one of its loose objects away.
function loose(all: Files): string {
  const root = mkdtempSync(join(tmpdir(), 'records-project-'));
  roots.push(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'user.email', `t${String.fromCharCode(0x40)}example.invalid`);
  git(root, 'config', 'gc.auto', '0');
  git(root, 'config', 'maintenance.auto', 'false');
  change(root, Object.fromEntries(all));
  return root;
}
// A commit on main of these files; null takes one away.
function change(repo: string, to: Record<string, string | null>): string {
  for (const [path, text] of Object.entries(to)) {
    if (text === null) rmSync(join(repo, path));
    else {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
  }
  git(repo, 'add', '--', ...Object.keys(to));
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'made-up change');
  return head(repo);
}

// The loose object of a file at a commit, moved aside; the function puts it back.
function takeAway(repo: string, commit: string, path: string): () => void {
  const id = git(repo, 'rev-parse', `${commit}:${path}`);
  const object = join(repo, '.git/objects', id.slice(0, 2), id.slice(2));
  const aside = join(repo, '.git', `aside-${id}`);
  renameSync(object, aside);
  return () => renameSync(aside, object);
}

const ROPE = `${BRIEFS}rope-test.md`;
const ITEM = 'rope-test.t1';

describe('entryAt', () => {
  it('gives the item as the build shows it, at that commit', async () => {
    const repo = loose(files());
    const adapter = await adapterOf();
    const item = adapter.build(input(repo)).display.items.find((i) => i.id === ITEM)!;
    const entry = adapter.answers.entryAt({ repo, commit: head(repo), item: ITEM })!;
    expect({ item: entry.item, fields: entry.fields }).toEqual({ item: ITEM, fields: item.fields });
    expect(Object.keys(entry).sort()).toEqual(['fields', 'item', 'place']);
  });

  it('gives null for a question that is answered there, or unknown', async () => {
    const repo = loose(files());
    const first = head(repo);
    const second = change(repo, { [ROPE]: brief({ turns: [turn({ answer: `lead, ${DAY}` })] }) });
    const { entryAt } = (await adapterOf()).answers;
    expect(entryAt({ repo, commit: second, item: ITEM })).toBeNull();
    expect(entryAt({ repo, commit: first, item: 'rope-test.t9' })).toBeNull();
    expect(entryAt({ repo, commit: first, item: ITEM })).not.toBeNull();
  });

  it('the place holds the kind, stream, feature, piece and the turn but its Answer', async () => {
    const repo = loose(files());
    const { entryAt } = (await adapterOf()).answers;
    const placeAt = (commit: string): string => entryAt({ repo, commit, item: ITEM })!.place!;
    const first = placeAt(head(repo));
    for (const part of ['piece', 'ropes', 'rope-supply', 'rope-test', 'Test the rope under load?', `- Needs: ${PRINCIPAL}`, '- Asked: 2026-12-06']) {
      expect(first).toContain(part);
    }
    expect(first).not.toContain('- Answer');
    for (const other of [{ stream: 'lamps' }, { feature: 'pier-lamps' }]) {
      expect(placeAt(change(repo, { [ROPE]: brief(other) }))).not.toBe(first);
    }
    expect(placeAt(change(repo, { [ROPE]: brief({ sits: 'Elsewhere.' }) }))).toBe(first);
    expect(placeAt(change(repo, { [ROPE]: brief({ title: 'rope-test, and the pier' }) }))).not.toBe(first);
  });

  it('the place holds the milestone too', async () => {
    const repo = loose(files());
    const { entryAt } = (await adapterOf()).answers;
    const placeAt = (commit: string): string => entryAt({ repo, commit, item: ITEM })!.place!;
    const first = placeAt(head(repo));
    const milestone = brief().replace('\nstate: open\n', '\nmilestone: pier-lit\nstate: open\n');
    expect(milestone).not.toBe(brief());
    expect(placeAt(change(repo, { [ROPE]: milestone }))).not.toBe(first);
  });

  it('the place holds the title and whether text stands where the card shows none', async () => {
    const repo = loose(files());
    const { entryAt } = (await adapterOf()).answers;
    const placeAt = (commit: string): string => entryAt({ repo, commit, item: ITEM })!.place!;
    const first = placeAt(head(repo));
    expect(first).toContain('# rope-test');
    // A line broken in two is still shown whole.
    expect(placeAt(change(repo, { [ROPE]: brief({ sits: 'Ropes,\nrope supply.', purpose: 'Proving the rope\nholds.' }) }))).toBe(first);
    for (const hidden of [{ under: 'Every yes also covers the pier.' }, { turns: ['Every yes also covers the pier.', '', turn()] }]) {
      expect(placeAt(change(repo, { [ROPE]: brief(hidden) }))).not.toBe(first);
    }
  });

  it('a caller that changes what it was given gets the old one at the next asking', async () => {
    const repo = loose(files());
    const commit = head(repo);
    const { entryAt } = (await adapterOf()).answers;
    const given = entryAt({ repo, commit, item: ITEM })!;
    const old = structuredClone(given);
    Object.assign(given.fields[0]!, { text: 'changed' });
    (given.fields as { name: string; text: string }[]).push({ name: 'by', text: 'tap' });
    Object.assign(given, { item: 'changed', place: 'changed' });
    expect(entryAt({ repo, commit, item: ITEM })).toEqual(old);
  });

  it('the environment is taken away after a throw in entryAt, recorded, restsOn and ready', async () => {
    const repo = loose(files());
    const parent = head(repo);
    const { entryAt, recorded, restsOn, ready } = (await adapterOf()).answers;
    const entry = entryAt({ repo, commit: parent, item: ITEM })!;
    const commit = change(repo, { [ROPE]: brief({ turns: [turn({ answer: `${PRINCIPAL}, "yes", ${DAY}` })] }) });
    takeAway(repo, commit, ROPE);
    const calls: [string, () => unknown][] = [
      ['entryAt', () => entryAt({ repo, commit, item: ITEM })],
      ['recorded', () => recorded!({ repo, commit, answer: { item: ITEM, text: 'yes', day: DAY }, entry })],
      ['restsOn', () => restsOn!({ repo, parent, commit, items: [ITEM] })],
      ['ready', () => ready!({ repo })],
    ];
    for (const [name, call] of calls) {
      environment.length = 0;
      expect(call, name).toThrow();
      expect(environment, name).toEqual(['set', 'taken away']);
    }
  });

  it('keeps what it read by repository and commit', async () => {
    const repo = loose(files());
    const commit = head(repo);
    const { entryAt } = (await adapterOf()).answers;
    const first = entryAt({ repo, commit, item: ITEM });
    const other = mkdtempSync(join(tmpdir(), 'records-project-copy-'));
    roots.push(other);
    cpSync(repo, other, { recursive: true });
    takeAway(repo, commit, ROPE);
    expect(entryAt({ repo, commit, item: ITEM })).toEqual(first);
    expect(entryAt({ repo, commit, item: 'rope-order.t1' })).not.toBeNull();
    // The same commit in another repository is read there.
    takeAway(other, commit, ROPE);
    expect(head(other)).toBe(commit);
    expect(() => entryAt({ repo: other, commit, item: ITEM })).toThrow();
  });

  it('a failed git call throws, and a failure is not kept', async () => {
    const repo = loose(files());
    const commit = head(repo);
    const { entryAt } = (await adapterOf()).answers;
    const back = takeAway(repo, commit, ROPE);
    expect(() => entryAt({ repo, commit, item: ITEM })).toThrow();
    back();
    expect(entryAt({ repo, commit, item: ITEM })).not.toBeNull();
  });

  it('records that were read and are refused give null', async () => {
    const repo = loose(files());
    const bad = change(repo, { 'wideawake.yaml': 'wideawake: 0.1.0\n' });
    const { entryAt } = (await adapterOf()).answers;
    expect(entryAt({ repo, commit: bad, item: ITEM })).toBeNull();
  });
});

describe('wordsFor', () => {
  const words = async (all: Files, answer: { item?: string; text?: string; day?: string } = {}) => {
    const repo = loose(all);
    const { wordsFor } = (await adapterOf()).answers;
    return wordsFor!({ repo, commit: head(repo), answer: { item: ITEM, text: 'yes', day: DAY, ...answer } });
  };

  it('gives the answer of the record and the one words line', async () => {
    expect(await words(files())).toEqual({
      answer: `${PRINCIPAL}, "yes", ${DAY}`,
      before: [`Principal-words: rope-test#T1: "yes" (${DAY})`],
    });
  });

  it('takes the key of the words line from the project file', async () => {
    expect(await words(files({}, {}, keyed('Odile-said')))).toEqual({
      answer: `${PRINCIPAL}, "yes", ${DAY}`,
      before: [`Odile-said: rope-test#T1: "yes" (${DAY})`],
    });
  });

  it('a text with a double quote is given whole', async () => {
    const text = 'use the "blue" rope';
    expect(await words(files(), { text })).toEqual({
      answer: `${PRINCIPAL}, "${text}", ${DAY}`,
      before: [`Principal-words: rope-test#T1: "${text}" (${DAY})`],
    });
  });

  it('keeps a brief whose lines end in a carriage return and a line feed', async () => {
    const all = files();
    all.set(ROPE, all.get(ROPE)!.replaceAll('\n', '\r\n'));
    expect(await words(all)).toEqual({ answer: `${PRINCIPAL}, "yes", ${DAY}`, before: [`Principal-words: rope-test#T1: "yes" (${DAY})`] });
  });

  it.each<[string, Files, { item?: string; text?: string; day?: string }]>([
    ['a day before Asked', files(), { day: '2026-12-05' }],
    ['a text of two lines', files(), { text: 'yes\nno' }],
    ['a text with a character that shows nothing', files(), { text: `yes${String.fromCharCode(0x200b)}` }],
    ['a turn that is not there', files(), { item: 'rope-test.t9' }],
  ])('gives null for %s', async (_name, all, answer) => {
    expect(await words(all, answer)).toBeNull();
  });

  it("gives 'unread' when the project file does not load there", async () => {
    expect(await words(files({}, {}, 'wideawake: 0.1.0\n'))).toBe('unread');
  });
});

describe('recorded and restsOn when called on their own', () => {
  const answer = { item: ITEM, text: 'yes', day: DAY };
  const answered = brief({ turns: [turn({ answer: `${PRINCIPAL}, "yes", ${DAY}` })] });

  it('recorded finds the answered turn; records that do not load give false', async () => {
    const repo = loose(files());
    const { entryAt, recorded } = (await adapterOf()).answers;
    const entry = entryAt({ repo, commit: head(repo), item: ITEM })!;
    const landed = change(repo, { [ROPE]: answered });
    expect(recorded!({ repo, commit: landed, answer, entry })).toBe(true);
    const bad = change(repo, { 'wideawake.yaml': 'wideawake: 0.1.0\n' });
    expect(recorded!({ repo, commit: bad, answer, entry })).toBe(false);
  });

  it('a failed git call throws from recorded and from restsOn', async () => {
    const repo = loose(files());
    const parent = head(repo);
    const { entryAt, recorded, restsOn } = (await adapterOf()).answers;
    const entry = entryAt({ repo, commit: parent, item: ITEM })!;
    const commit = change(repo, { [ROPE]: answered });
    takeAway(repo, commit, ROPE);
    expect(() => recorded!({ repo, commit, answer, entry })).toThrow();
    expect(() => restsOn!({ repo, parent, commit, items: [ITEM] })).toThrow();
  });
});
