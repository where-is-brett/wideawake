// An adapter's part `answers`: which command a project gets, and what the command does with a part. The dispatch is run for
// real in made-up folders. The rows below it hold the command against real signatures, with made-up keys and a tea stall.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerLine, answerMark, parseMark, sessionMark } from '../format/answer-rules.js';
import { base64urlEncode, fingerprint } from '../format/contract.js';
import type { Field } from '../format/display.ts';
import { nodeSha256 } from '../heavy/test-assertion.ts';
import { madeUpAnswers } from '../package/made-up-answers.ts';
import type { AnswerEntry, AnswersIO, AnswersPart } from './registry.ts';

const root = join(import.meta.dirname, '..');
const BIN = join(root, 'package', 'bin.ts');
const OWN = join(root, 'mac', 'wideawake.ts');
const HOST = 'dash.example.test';
// No Mac has a key file for this made-up name.
const ID = 'made-up-stall';
const NO_KEYS = `no answer keys on this Mac: /Library/Wideawake/${ID}/answer-keys.json\n`;
const FIXED = 'no answers command for this project\n';

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (label: string): string => {
  const d = realpathSync.native(mkdtempSync(join(tmpdir(), `answers-part-${label}-`)));
  made.push(d);
  return d;
};

// ---- the dispatch ----

const PART = 'export const answers = { entryAt: () => null };\n';
const OWN_FILE = "export const answersCommand = async (_args, io) => { io.out('own\\n'); return 7; };\n";

interface Folder {
  part?: string; // added to the adapter's index.ts
  adapter?: string; // the whole index.ts instead
  own?: (path: string) => void; // makes something at the own file's path
  settings?: string | null; // deploy/mac/settings; null: none
}

function folder(of: Folder = {}): string {
  const dir = temp('project');
  writeFileSync(join(dir, 'package.json'), '{ "private": true, "type": "module" }\n');
  const at = join(dir, 'adapters', ID);
  mkdirSync(join(at, 'answers'), { recursive: true });
  const head = [
    "export const timeZone = 'UTC';",
    `export const SPOOL = ${JSON.stringify(join(dir, 'spool'))};`,
    `export const defaultRepo = ${JSON.stringify(join(dir, 'no-repository'))};`,
    'export const build = () => ({});',
    '',
  ].join('\n');
  writeFileSync(join(at, 'index.ts'), of.adapter ?? head + (of.part ?? ''));
  of.own?.(join(at, 'answers', 'wideawake-answers.ts'));
  const settings = of.settings === undefined ? `host=${HOST}\n` : of.settings;
  if (settings !== null) {
    mkdirSync(join(dir, 'deploy', 'mac'), { recursive: true });
    writeFileSync(join(dir, 'deploy', 'mac', 'settings'), settings);
  }
  return dir;
}
const ownFile = (text: string) => (path: string) => writeFileSync(path, text);

// The installed command, run in the project's folder; or another script, with the adapters named.
function command(dir: string, args: string[] = ['answers'], script = BIN) {
  const env = {
    PATH: process.env['PATH'] ?? '',
    HOME: temp('home'),
    TMPDIR: temp('tmp'),
    ...(script === BIN ? {} : { WIDEAWAKE_ADAPTERS: join(dir, 'adapters') }),
  };
  const r = spawnSync(process.execPath, [script, ...args], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

// The two options that name the project through a machine list.
function listed(dir: string, site: string | null): string[] {
  const list = join(dir, 'machine.list');
  const lines = [
    'format=1', 'user=someone', `rules_page=${join(dir, 'rules.md')}`, `managed_settings=${join(dir, 'managed.json')}`,
    `project.${ID}.repo=${join(dir, 'no-repository')}`, `project.${ID}.spool=${join(dir, 'base')}`,
    ...(site === null ? [] : [`project.${ID}.site=${site}`]), '',
  ];
  writeFileSync(list, lines.join('\n'), { mode: 0o600 });
  return ['--list', list, '--project', ID];
}

const noKeys = { code: 1, out: NO_KEYS, err: '' };
const fixed = { code: 2, out: '', err: FIXED };
const noHost = { code: 1, out: '', err: 'no host setting\n' };

test('a part alone gets as far as the keys of this Mac, under the name the registry lists', () => {
  expect(command(folder({ part: PART }))).toEqual(noKeys);
});

test('a part with its other functions left undefined is a part', () => {
  const part = 'export const answers = { entryAt: () => null, wordsFor: undefined, recorded: undefined, restsOn: undefined, ready: undefined };\n';
  expect(command(folder({ part }))).toEqual(noKeys);
});

test('with a machine list the host is the site of the list', () => {
  const dir = folder({ part: PART, settings: null });
  expect(command(dir, [...listed(dir, HOST), 'answers'])).toEqual(noKeys);
});

test('a listed project with no site has no host, whatever the settings file says', () => {
  const dir = folder({ part: PART });
  expect(command(dir, [...listed(dir, null), 'answers'])).toEqual(noHost);
});

test.each([
  ['no settings file', null],
  ['two host lines', `host=${HOST}\nhost=other.example.test\n`],
  ['no host line', 'name=made-up\n'],
  ['a host that is none', 'host=not a host\n'],
])('with %s there is no host setting', (_name, settings) => {
  expect(command(folder({ part: PART, settings }))).toEqual(noHost);
});

test("this repository's own command reads the settings of its own folder, which has none", () => {
  expect(command(folder({ part: PART }), ['answers'], OWN)).toEqual(noHost);
});

test("the adapter's own answers file wins over its part", () => {
  expect(command(folder({ part: PART, own: ownFile(OWN_FILE) }))).toEqual({ code: 7, out: 'own\n', err: '' });
});

test.each<[string, (path: string) => void]>([
  ['that throws', ownFile("throw new Error('SECRET-TEXT-FROM-THE-FILE');\n")],
  ['with no command', ownFile('export const other = 1;\n')],
  ['that is a folder', (path) => mkdirSync(path)],
  ['that is a link to nothing', (path) => symlinkSync(join(path, '..', 'gone'), path)],
])('an own answers file %s never falls through to the part', (_name, own) => {
  expect(command(folder({ part: PART, own }))).toEqual(fixed);
});

test('neither an own file nor a part gives the fixed line', () => {
  expect(command(folder())).toEqual(fixed);
});

test.each([
  ['answers that is a number', '5'],
  ['answers that is a text', "'yes'"],
  ['answers that is null', 'null'],
  ['no entryAt', '{}'],
  ['an entryAt that is no function', '{ entryAt: 5 }'],
  ['a wordsFor that is no function', '{ entryAt: () => null, wordsFor: 5 }'],
  ['a wordsFor that is null', '{ entryAt: () => null, wordsFor: null }'],
  ['a recorded that is no function', '{ entryAt: () => null, recorded: true }'],
  ['a restsOn that is no function', "{ entryAt: () => null, restsOn: 'no' }"],
  ['a ready that is no function', "{ entryAt: () => null, ready: 'not now' }"],
  ['a ready that is null', '{ entryAt: () => null, ready: null }'],
  ['an entryAt that throws when read', "{ get entryAt() { throw new Error('SECRET-TEXT-FROM-THE-PART'); } }"],
  ['a wordsFor that throws when read', "{ entryAt: () => null, get wordsFor() { throw new Error('SECRET-TEXT-FROM-THE-PART'); } }"],
])('a part with %s gives the fixed line', (_name, value) => {
  expect(command(folder({ part: `export const answers = ${value};\n` }))).toEqual(fixed);
});

const THROWING = "throw new Error('SECRET-TEXT-FROM-THE-ADAPTER');\n";

test("in this repository an adapter that cannot be loaded gives the fixed line", () => {
  expect(command(folder({ adapter: THROWING }), ['answers'], OWN)).toEqual(fixed);
});

test("for the installed command an adapter that cannot be loaded gives the loader's own line", () => {
  const dir = folder({ adapter: THROWING });
  const r = command(dir);
  expect(r.code).toBe(2);
  expect(r.err).toContain(`wideawake: cannot load ${join(dir, 'adapters', ID, 'index.ts')}: `);
  expect(r.err).not.toContain('no answers command');
});

test("an own answers file runs in a copy of mac/ that holds neither the one command nor the part's", () => {
  const copy = temp('copy');
  mkdirSync(join(copy, 'mac'));
  for (const f of readdirSync(join(root, 'mac'))) {
    if (f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'answers.ts' && f !== 'answers-part.ts') cpSync(join(root, 'mac', f), join(copy, 'mac', f));
  }
  for (const d of ['format', 'heavy', 'machine', 'site', 'scripts']) symlinkSync(join(root, d), join(copy, d));
  expect(command(folder({ part: PART, own: ownFile(OWN_FILE) }), ['answers'], join(copy, 'mac', 'wideawake.ts'))).toEqual({ code: 7, out: 'own\n', err: '' });
});

// ---- the command of a part ----

const PROJECT = 'tea-stall';
const ITEM = 'kettle.q1';
const FIELDS: Field[] = [
  { name: 'question', text: 'Ship the made-up thing?' },
  { name: 'proposal', text: 'Yes' },
  { name: 'option', text: 'No' },
  { name: 'why', text: 'A made-up reason.' },
  { name: 'otherwise', text: 'Nothing happens.' },
  { name: 'meanwhile', text: 'We wait.' },
  { name: 'context', text: 'A made-up place.' },
  { name: 'purpose', text: 'A made-up purpose.' },
  { name: 'asked', text: '2026-12-01' },
  { name: 'by', text: 'tap' },
];
const BUILT = '2026-12-02T12:00:00Z';
const LANDED = '2026-12-03T12:00:00Z';
const RUN = ['--now', '2026-12-03T12:00:00Z'];
const NOW_LINE = 'landing day 2026-12-03 from --now';

function git(repo: string, args: string[], date: string): string {
  const env = { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date };
  return execFileSync('/usr/bin/git', ['-C', repo, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function commit(repo: string, message: string, date: string): string {
  git(repo, ['commit', '-q', '--allow-empty', '-m', message], date);
  return git(repo, ['rev-parse', 'HEAD'], date);
}

interface Says {
  item?: string;
  part?: Partial<AnswersPart>;
  entry?: (commit: string, built: string) => AnswerEntry | null; // the entry at a commit
  history?: (id: string) => string; // one more message on main, before the run
  timeZone?: string;
  keys?: { refusal: string };
}

async function world(says: Says = {}) {
  const item = says.item ?? ITEM;
  const repo = temp('repo');
  git(repo, ['init', '-q', '-b', 'main'], BUILT);
  git(repo, ['config', 'user.name', 't'], BUILT);
  git(repo, ['config', 'user.email', 't@example.invalid'], BUILT);
  const built = commit(repo, 'built', BUILT);
  const answered = await madeUpAnswers({ project: PROJECT, item, fields: FIELDS, builtFrom: built });
  const answer = answered.answers[0]!;
  const session = answered.sessions[0]!;
  const main = says.history === undefined ? built : commit(repo, says.history(answer.id), BUILT);
  const spool = temp('spool');
  writeFileSync(join(spool, 'answers.json'), JSON.stringify({ answers: answered.answers, sessions: answered.sessions }));

  const spki = answered.passkey.spki;
  const key = { fingerprint: await fingerprint(spki, nodeSha256), spki: base64urlEncode(spki), from: '2026-01-01', until: null };
  const keyCalls: string[] = [];
  const keysOf = async (project: string) => {
    keyCalls.push(project);
    return says.keys ?? { keys: [key] };
  };

  const entryCalls: unknown[] = [];
  const part: AnswersPart = {
    entryAt: (input) => {
      entryCalls.push(input);
      return says.entry === undefined ? { item: input.item, fields: FIELDS } : says.entry(input.commit, built);
    },
    ...says.part,
  };
  const { partCommand } = await import('./answers-part.ts');
  const of = { project: PROJECT, timeZone: says.timeZone ?? 'UTC', defaultRepo: repo, host: (): string | null => HOST };
  const run = partCommand(part, of, keysOf);
  const typed = async (args: string[], project?: AnswersIO['project']) => {
    let out = '';
    let err = '';
    const io: AnswersIO = { spool, out: (s) => void (out += s), err: (s) => void (err += s), ...(project === undefined ? {} : { project }) };
    const code = await run(args, io);
    return { code, out: out === '' ? [] : out.replace(/\n$/, '').split('\n'), err };
  };
  const marks = [sessionMark(session)!, answerMark(answer, item)!];
  return {
    repo, spool, built, main, answer, session, marks, keyCalls, entryCalls, typed, answered,
    id: answer.id,
    words: answerLine(answer)!,
    run: () => typed(RUN),
    land: (lines: string[] = marks) => commit(repo, `landed\n\n${lines.join('\n')}`, LANDED),
    landed: (sha: string) => typed(['landed', sha, answer.id]),
    receipts: (): unknown[] => {
      const outbox = join(spool, 'outbox');
      if (!existsSync(outbox)) return [];
      return readdirSync(outbox)
        .sort()
        .flatMap((f) => (JSON.parse(readFileSync(join(outbox, f), 'utf8')) as { receipts: unknown[] }).receipts);
    },
  };
}

type World = Awaited<ReturnType<typeof world>>;

const passOf = (s: World, words = s.words, before: string[] = []) => ({
  code: 0, err: '', out: [NOW_LINE, `pass ${s.id} ${s.answer.item}`, `  Answer: ${words}`, 'lines:', ...before, ...s.marks],
});
const refusedRun = (s: World, reason: string) => ({ code: 0, err: '', out: [NOW_LINE, `not-recorded ${s.id} ${reason}`] });
const pickedUp = (s: World) => ({ id: s.id, state: 'picked-up', commit: null, reason: null });
const landedReceipt = (s: World, sha: string) => ({ id: s.id, state: 'landed', commit: sha, reason: null });

test('a tap passes, and without wordsFor its words are those of the answer line, with nothing above the marks', async () => {
  const s = await world();
  expect(s.words).toBe(`By tap, "Yes", 2026-12-03, ${s.id}`);
  expect(await s.run()).toEqual(passOf(s));
});

test('landed checks it again and gives one receipt', async () => {
  const s = await world();
  await s.run();
  const sha = s.land();
  expect(await s.landed(sha)).toEqual({ code: 0, err: '', out: [] });
  expect(s.receipts()).toEqual([pickedUp(s), landedReceipt(s, sha)]);
});

test('the words of wordsFor are printed, its lines above the marks, and landed wants those lines', async () => {
  const part: Partial<AnswersPart> = { wordsFor: () => ({ answer: 'the words of the record', before: ['Said: yes'] }) };
  const s = await world({ part });
  expect(await s.run()).toEqual(passOf(s, 'the words of the record', ['Said: yes']));
  expect(await s.landed(s.land(['Said: yes', ...s.marks]))).toEqual({ code: 0, err: '', out: [] });
  // A landing without the line, in a world of its own: a second one on the same main would be answered already.
  const other = await world({ part });
  await other.run();
  expect(await other.landed(other.land())).toEqual({ code: 1, err: '', out: [`refused ${other.id} words missing`] });
});

test.each([['null', null], ['unread', 'unread' as const]])('wordsFor that gives %s refuses the answer as barred', async (_name, gives) => {
  const s = await world({ part: { wordsFor: () => gives } });
  expect(await s.run()).toEqual(refusedRun(s, 'barred'));
});

test('a part gets only what its types name, with the commit asked about', async () => {
  const wordCalls: unknown[] = [];
  const records: unknown[] = [];
  const rests: unknown[] = [];
  const s = await world({
    history: () => 'next',
    part: {
      wordsFor: (input) => {
        wordCalls.push(input);
        return { answer: 'read', before: [] };
      },
      recorded: (input) => {
        records.push(input);
        return true;
      },
      restsOn: (input) => {
        rests.push(input);
        return [];
      },
    },
  });
  await s.run();
  const given = { item: ITEM, text: 'Yes', day: '2026-12-03' };
  expect(wordCalls).toStrictEqual([{ repo: s.repo, commit: s.main, answer: given }]);
  expect(s.entryCalls).toContainEqual({ repo: s.repo, commit: s.main, item: ITEM });
  expect(s.entryCalls).toContainEqual({ repo: s.repo, commit: s.built, item: ITEM });
  for (const call of s.entryCalls) expect(Object.keys(call as object).sort()).toEqual(['commit', 'item', 'repo']);
  const sha = s.land();
  expect(await s.landed(sha)).toEqual({ code: 0, err: '', out: [] });
  expect(records).toStrictEqual([{ repo: s.repo, commit: sha, answer: given, entry: { item: ITEM, fields: FIELDS } }]);
  expect(rests).toStrictEqual([{ repo: s.repo, parent: s.main, commit: sha, items: [ITEM] }]);
});

test("a part's functions are called on the part", async () => {
  const stall = {
    fields: FIELDS,
    entryAt(input: { item: string }) {
      return { item: input.item, fields: this.fields };
    },
    wordsFor() {
      return { answer: `${this.fields.length} fields`, before: [] };
    },
    recorded() {
      return this.fields === FIELDS;
    },
    restsOn() {
      return this.fields.slice(0, 0).map((f) => f.text);
    },
    ready() {
      return this.fields === FIELDS ? null : 'not the same stall';
    },
  };
  const s = await world({ part: stall });
  expect(await s.run()).toEqual(passOf(s, '10 fields'));
  const sha = s.land();
  expect(await s.landed(sha)).toEqual({ code: 0, err: '', out: [] });
});

test('the keys are asked for once in a run and once for a landing, under the project name', async () => {
  const s = await world();
  await s.run();
  expect(s.keyCalls).toEqual([PROJECT]);
  await s.landed(s.land());
  expect(s.keyCalls).toEqual([PROJECT, PROJECT]);
});

test('a refusal about the keys is the line, and nothing is read or written', async () => {
  const s = await world({ keys: { refusal: 'answer keys refused: made up' } });
  expect(await s.run()).toEqual({ code: 1, err: '', out: ['answer keys refused: made up'] });
  expect(s.entryCalls).toEqual([]);
  expect(readdirSync(s.spool)).toEqual(['answers.json']);
});

const NOT_NOW = 'not now: the made-up records are being moved';

test('a line from ready is the whole output, and nothing is read or written', async () => {
  const s = await world({ part: { ready: () => NOT_NOW } });
  expect(await s.run()).toEqual({ code: 1, err: '', out: [NOT_NOW] });
  expect(s.entryCalls).toEqual([]);
  expect(readdirSync(s.spool)).toEqual(['answers.json']);
});

test('a line from ready stops a landing, with no receipt', async () => {
  let line: string | null = null;
  const s = await world({ part: { ready: () => line } });
  await s.run();
  const sha = s.land();
  line = NOT_NOW;
  expect(await s.landed(sha)).toEqual({ code: 1, err: '', out: [NOT_NOW] });
  expect(s.receipts()).toEqual([pickedUp(s)]);
});

test('a line of ready with a control character and a line end comes out visible, on one line', async () => {
  const slash = String.fromCharCode(92);
  const s = await world({ part: { ready: () => `not${String.fromCharCode(27)}now\nlater` } });
  expect(await s.run()).toEqual({ code: 1, err: '', out: [`not${slash}u{1b}now${slash}u{a}later`] });
});

test('ready that gives null goes on', async () => {
  let asked = 0;
  const ready = () => {
    asked++;
    return null;
  };
  const s = await world({ part: { ready } });
  expect(await s.run()).toEqual(passOf(s));
  expect(asked).toBe(1);
});

test('ready is not asked when the keys are refused', async () => {
  let asked = 0;
  const s = await world({ keys: { refusal: 'answer keys refused: made up' }, part: { ready: () => `asked ${++asked}` } });
  expect(await s.run()).toEqual({ code: 1, err: '', out: ['answer keys refused: made up'] });
  expect(asked).toBe(0);
});

const readyCalls = () => {
  const calls: unknown[] = [];
  const ready = (input: { repo: string }) => {
    calls.push(input);
    return NOT_NOW;
  };
  return { calls, part: { ready } };
};

test('ready gets the repository of the run, the one of --repo when given', async () => {
  const { calls, part } = readyCalls();
  const s = await world({ part });
  const other = temp('other-repo');
  await s.run();
  await s.typed(['--repo', other, ...RUN]);
  expect(calls).toStrictEqual([{ repo: s.repo }, { repo: other }]);
});

test('ready gets the repository in landed too', async () => {
  const { calls, part } = readyCalls();
  const s = await world({ part });
  await s.landed(s.built);
  expect(calls).toStrictEqual([{ repo: s.repo }]);
});

test.each<[string, () => unknown]>([
  ['gives a number', () => 5],
  ['gives nothing', () => undefined],
  ['gives a promise', () => Promise.resolve(null)],
  ['gives an object that makes a text', () => ({ toString: () => 'SECRET-TEXT-FROM-THE-PART' })],
  ['throws', () => thrown()],
])('a ready that %s gives the fixed line, never its text', async (_name, ready) => {
  const s = await world({ part: { ready: ready as () => string | null } });
  expect(await s.run()).toEqual(failed);
  expect(readdirSync(s.spool)).toEqual(['answers.json']);
});

const placed = (place: string | undefined): AnswerEntry => ({ item: ITEM, fields: FIELDS, ...(place === undefined ? {} : { place }) });

test.each([
  ['another place', 'shelf', 'counter'],
  ['a place now where there was none', undefined, 'counter'],
  ['no place now where there was one', 'shelf', undefined],
])('%s is changed', async (_name, was, now) => {
  const s = await world({ history: () => 'next', entry: (at, built) => placed(at === built ? was : now) });
  expect(await s.run()).toEqual(refusedRun(s, 'changed'));
});

test('the same place passes', async () => {
  const s = await world({ history: () => 'next', entry: () => placed('shelf') });
  expect(await s.run()).toEqual(passOf(s));
});

test('a changed question is refused for good, since the entry as it stands is well formed', async () => {
  const other = FIELDS.map((f) => (f.name === 'why' ? { name: f.name, text: 'Another made-up reason.' } : f));
  const s = await world({ history: () => 'next', entry: (at, built) => ({ item: ITEM, fields: at === built ? FIELDS : other }) });
  expect(await s.typed([])).toEqual({ code: 0, err: '', out: [`not-recorded ${s.id} changed`] });
  expect(s.receipts()).toEqual([{ id: s.id, state: 'not-recorded', commit: null, reason: 'changed' }, pickedUp(s)]);
});

test('the printed mark begins with the prefix in small letters and reads back as the same answer', async () => {
  const s = await world();
  const { out } = await s.run();
  const line = out.at(-1)!;
  expect(line.toLowerCase().startsWith('answer-')).toBe(true);
  expect(parseMark(line)).toMatchObject({ name: 'answer', answer: { id: s.id, item: ITEM } });
});

test('an id on a line of main that begins with the prefix, in any case, counts as answered', async () => {
  const s = await world({ history: (id) => `notes\n\nANSWER-note: ${id}` });
  expect(await s.run()).toEqual(refusedRun(s, 'answered'));
});

test('a part with no recorded and no restsOn still gets the check again: a run names a landing it did not confirm', async () => {
  const s = await world();
  await s.run();
  const sha = s.land();
  expect((await s.run()).out).toEqual([NOW_LINE, `not confirmed ${s.id} ${sha}`]);
});

test.each<[string, unknown]>([['false', false], ['a promise of true', Promise.resolve(true)], ['a text', 'yes']])(
  'recorded that gives %s is not as signed',
  async (_name, gives) => {
    const s = await world({ part: { recorded: () => gives as boolean } });
    await s.run();
    expect(await s.landed(s.land())).toEqual({ code: 1, err: '', out: [`refused ${s.id} not as signed`] });
    expect(s.receipts()).toEqual([pickedUp(s)]);
  },
);

test('the lines of restsOn are printed, and no receipt goes out', async () => {
  const s = await world({ part: { restsOn: () => ['a made-up change', 'another one'] } });
  await s.run();
  const sha = s.land();
  expect(await s.landed(sha)).toEqual({
    code: 1, err: '',
    out: [`refused ${sha} also rests on these words: a made-up change`, `refused ${sha} also rests on these words: another one`],
  });
  expect(s.receipts()).toEqual([pickedUp(s)]);
});

const failed = { code: 1, out: [], err: 'wideawake answers failed\n' };
const thrown = (): never => {
  throw new Error('SECRET-TEXT-FROM-THE-PART');
};

test.each<[string, Partial<AnswersPart>]>([['entryAt', { entryAt: thrown }], ['wordsFor', { wordsFor: thrown }]])(
  "the part's %s that throws in a run gives the fixed line, never its text",
  async (_name, part) => {
    const s = await world({ part });
    expect(await s.run()).toEqual(failed);
  },
);

test.each<[string, Partial<AnswersPart>]>([['recorded', { recorded: thrown }], ['restsOn', { restsOn: thrown }]])(
  "the part's %s that throws at a landing gives the fixed line, never its text",
  async (_name, part) => {
    const s = await world({ part });
    await s.run();
    expect(await s.landed(s.land())).toEqual(failed);
    expect(s.receipts()).toEqual([pickedUp(s)]);
  },
);

test('an entryAt that gives a promise is no pass', async () => {
  const s = await world({ entry: () => Promise.resolve({ item: ITEM, fields: FIELDS }) as unknown as AnswerEntry });
  expect(await s.run()).toEqual(refusedRun(s, 'not-waiting'));
});

test('an item whose id has not the shape gives no pass, and the part is not asked', async () => {
  const s = await world({ item: 'Kettle One' });
  expect(await s.run()).toEqual({ code: 0, err: '', out: [NOW_LINE, 'skipped answers[0]'] });
  expect(s.entryCalls).toEqual([]);
});

test("the days are those of the part's time zone", async () => {
  const s = await world({ timeZone: 'Pacific/Kiritimati' });
  expect((await s.run()).out[0]).toBe('landing day 2026-12-04 from --now');
});

test('a project that was named brings its own host, and without one there is no host setting', async () => {
  const s = await world();
  const named = (host: string | null) => s.typed(RUN, { id: PROJECT, repo: s.repo, host });
  expect(await named(null)).toEqual({ code: 1, out: [], err: 'no host setting\n' });
  expect(await named(HOST)).toEqual(passOf(s));
});

// ---- what a part gives, checked and copied ----

// A part is run with its types stripped, so it may give anything.
const anything = <T>(value: unknown): T => value as T;

// The installed command, with another text loaded in place of one module of mac/.
function standingIn(dir: string, module: string, text: string, args: string[]) {
  const hook = join(temp('hook'), 'stand-in.mjs');
  writeFileSync(
    hook,
    [
      "import { registerHooks } from 'node:module';",
      'registerHooks({',
      '  load(url, context, nextLoad) {',
      `    if (!url.endsWith(${JSON.stringify(`/mac/${module}`)})) return nextLoad(url, context);`,
      `    return { format: 'module', shortCircuit: true, source: ${JSON.stringify(text)} };`,
      '  },',
      '});',
      '',
    ].join('\n'),
  );
  const env = { PATH: process.env['PATH'] ?? '', HOME: temp('home'), TMPDIR: temp('tmp') };
  const r = spawnSync(process.execPath, ['--import', hook, BIN, ...args], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test("the adapter's time zone reaches the command", () => {
  const dir = folder({ part: PART });
  const index = join(dir, 'adapters', ID, 'index.ts');
  writeFileSync(index, readFileSync(index, 'utf8').replace("timeZone = 'UTC'", "timeZone = 'Pacific/Kiritimati'"));
  // The keys of this Mac are stood in for, so that the run gets as far as the landing day.
  const keys = 'export const keysOnThisMac = async () => ({ keys: [] });';
  expect(standingIn(dir, 'answer-keys.ts', keys, ['answers', ...RUN])).toEqual({ code: 0, out: 'landing day 2026-12-04 from --now\n', err: '' });
});

test('a module of the one command that cannot be loaded is a failure, not a missing command', () => {
  const broken = "throw new Error('SECRET-TEXT-FROM-THE-MODULE');";
  expect(standingIn(folder({ part: PART }), 'answers.ts', broken, ['answers'])).toEqual({ code: 1, out: '', err: 'wideawake answers failed\n' });
});

const without = <T extends object>(value: T): T => Object.assign(Object.create(null) as T, value);
const frozenEntry = () => Object.freeze({ item: ITEM, fields: Object.freeze(FIELDS.map((f) => Object.freeze({ ...f }))) });
const bareEntry = () => without({ item: ITEM, fields: FIELDS.map((f) => without(f)) });

test.each<[string, () => unknown]>([['frozen, with frozen fields', frozenEntry], ['without a prototype, like its fields', bareEntry]])(
  'an entry that is %s passes',
  async (_name, entry) => {
    const s = await world({ entry: () => anything(entry()) });
    expect(await s.run()).toEqual(passOf(s));
  },
);

test('words without a prototype, with lines above made by map, pass', async () => {
  const s = await world({ part: { wordsFor: () => without({ answer: 'read', before: ['yes'].map((t) => `Said: ${t}`) }) } });
  expect(await s.run()).toEqual(passOf(s, 'read', ['Said: yes']));
});

const noReceiptBut = async (s: World, sha: string) => {
  expect(await s.landed(sha)).toEqual(failed);
  expect(s.receipts()).toEqual([pickedUp(s)]);
};

test.each<[string, () => unknown]>([
  ['a Set', () => new Set(['a made-up change'])],
  ['a generator', () => ['a made-up change'].values()],
  ['nothing', () => undefined],
  ['a promise', () => Promise.resolve([])],
  ['an array that holds a number', () => ['a made-up change', 5]],
])('restsOn that gives %s gives the fixed line, and no landed receipt', async (_name, gives) => {
  const s = await world({ part: { restsOn: () => anything(gives()) } });
  await s.run();
  await noReceiptBut(s, s.land());
});

test.each<[string, (fields: Field[], place: { place: string }) => (first: boolean) => void]>([
  ['a field rewritten', (fields) => (built) => void (fields[3]!.text = built ? 'A made-up reason.' : 'Another made-up reason.')],
  ['the field list refilled', (fields) => (built) => void fields.splice(3, 1, { name: 'why', text: built ? 'A made-up reason.' : 'Another made-up reason.' })],
  ['another place', (_fields, entry) => (built) => void (entry.place = built ? 'shelf' : 'counter')],
])('one entry object with %s between the two commits is changed', async (_name, how) => {
  const one = { item: ITEM, fields: FIELDS.map((f) => ({ ...f })), place: 'shelf' };
  const refill = how(one.fields, one);
  const s = await world({
    history: () => 'next',
    entry: (at, built) => {
      refill(at === built);
      return one;
    },
  });
  expect(await s.run()).toEqual(refusedRun(s, 'changed'));
});

const CHANGED = FIELDS.map((f) => (f.name === 'why' ? { name: f.name, text: 'Another made-up reason.' } : f));

test.each<[string, Record<string, unknown>]>([
  ['a place that is nothing', { item: ITEM, fields: CHANGED, place: undefined }],
  ['a malformed field list', { item: ITEM, fields: CHANGED.map((f) => ({ ...f, more: 'x' })) }],
])('one object with %s on main, refilled where the answer was built, does not pass', async (_name, onMain) => {
  const one: Record<string, unknown> = {};
  const s = await world({
    history: () => 'next',
    entry: (at, built) => {
      for (const key of Object.keys(one)) delete one[key];
      return anything(Object.assign(one, at === built ? good() : onMain));
    },
  });
  // Without --now, so that a refusal that is final would be sent.
  expect(await s.typed([])).toEqual({ code: 0, err: '', out: [`not-recorded ${s.id} not-waiting`] });
  expect(s.receipts()).toEqual([pickedUp(s)]);
});

test('one words object refilled for two answers prints each its own', async () => {
  const words = { answer: '', before: [] as string[] };
  const s = await world({
    part: {
      wordsFor: (input) => {
        words.answer = `words of ${input.answer.item}`;
        words.before.splice(0, words.before.length, `Said of ${input.answer.item}`);
        return words;
      },
    },
  });
  const more = await madeUpAnswers({ project: PROJECT, item: 'pot.q2', fields: FIELDS, builtFrom: s.built, passkey: s.answered.passkey });
  const [answer, session] = [more.answers[0]!, more.sessions[0]!];
  writeFileSync(join(s.spool, 'answers.json'), JSON.stringify({ answers: [s.answer, answer], sessions: [s.session, session] }));
  expect((await s.run()).out).toEqual([
    NOW_LINE,
    `pass ${s.id} ${ITEM}`, `  Answer: words of ${ITEM}`,
    `pass ${answer.id} pot.q2`, '  Answer: words of pot.q2',
    'lines:',
    `Said of ${ITEM}`, 'Said of pot.q2',
    s.marks[0], sessionMark(session), s.marks[1], answerMark(answer, 'pot.q2'),
  ]);
});

const CONTROL = String.fromCharCode(27);
let readings = 0;

test.each<[string, () => unknown]>([
  ['a `before` that is an accessor',() => ({ answer: 'read', get before() { return readings++ === 0 ? [] : ['Said: other']; } })],
  ['only `before`', () => ({ before: [] })],
  ['a number', () => 5],
  ['a promise', () => Promise.resolve({ answer: 'read', before: [] })],
  ['one key more', () => ({ answer: 'read', before: [], more: 'x' })],
  ['an answer that is no text', () => ({ answer: 5, before: [] })],
  ['a `before` that is a Set', () => ({ answer: 'read', before: new Set() })],
  ['a number above', () => ({ answer: 'read', before: [5] })],
  ['a barred character in the answer', () => ({ answer: `re${CONTROL}ad`, before: [] })],
  ['a barred character above', () => ({ answer: 'read', before: [`Sa${CONTROL}id`] })],
])('wordsFor that gives %s gives the fixed line', async (_name, gives) => {
  const s = await world({ part: { wordsFor: () => anything(gives()) } });
  expect(await s.run()).toEqual(failed);
  expect(readdirSync(s.spool)).toEqual(['answers.json']);
});

const good = (): AnswerEntry => ({ item: ITEM, fields: FIELDS });

test.each<[string, () => unknown]>([
  ['nothing', () => undefined],
  ['a promise', () => Promise.resolve(good())],
  ['a malformed entry', () => ({ item: ITEM, fields: [] })],
  ['an entry of another item', () => ({ item: 'pot.q2', fields: FIELDS })],
])('an entry that is %s where the answer was built is changed, and not refused for good', async (_name, atBuilt) => {
  const s = await world({ history: () => 'next', entry: (at, built) => (at === built ? anything(atBuilt()) : good()) });
  // Without --now, so that a refusal that is final is sent. "changed" comes before the days are looked at.
  expect(await s.typed([])).toEqual({ code: 0, err: '', out: [`not-recorded ${s.id} changed`] });
  expect(s.receipts()).toEqual([pickedUp(s)]);
});

test('a question that did not wait where the answer was built is refused for good', async () => {
  const s = await world({ history: () => 'next', entry: (at, built) => (at === built ? null : good()) });
  expect(await s.typed([])).toEqual({ code: 0, err: '', out: [`not-recorded ${s.id} changed`] });
  expect(s.receipts()).toEqual([{ id: s.id, state: 'not-recorded', commit: null, reason: 'changed' }, pickedUp(s)]);
});

// A rejection that nothing takes is printed by the process, with its text.
async function untaken<T>(use: () => Promise<T>): Promise<{ value: T; reasons: unknown[] }> {
  const reasons: unknown[] = [];
  const note = (reason: unknown) => void reasons.push(reason);
  process.on('unhandledRejection', note);
  try {
    const value = await use();
    await new Promise((done) => setTimeout(done, 20));
    return { value, reasons };
  } finally {
    process.off('unhandledRejection', note);
  }
}
const rejected = () => anything<never>(Promise.reject(new Error('SECRET-TEXT-FROM-THE-PART')));

test('an entryAt that gives a rejecting promise is no pass, and its text is nowhere', async () => {
  const s = await world({ part: { entryAt: rejected } });
  expect(await untaken(() => s.run())).toEqual({ value: refusedRun(s, 'not-waiting'), reasons: [] });
});

test.each<[string, Partial<AnswersPart>]>([['wordsFor', { wordsFor: rejected }], ['ready', { ready: rejected }]])(
  "the part's %s that gives a rejecting promise gives the fixed line, and its text is nowhere",
  async (_name, part) => {
    const s = await world({ part });
    expect(await untaken(() => s.run())).toEqual({ value: failed, reasons: [] });
  },
);

test('a recorded that gives a rejecting promise is not as signed, and its text is nowhere', async () => {
  const s = await world({ part: { recorded: rejected } });
  await s.run();
  const sha = s.land();
  expect(await untaken(() => s.landed(sha))).toEqual({ value: { code: 1, err: '', out: [`refused ${s.id} not as signed`] }, reasons: [] });
});

test('a rejecting promise that brings its own catch is taken all the same', async () => {
  const own = () => {
    const late = rejected() as unknown as Promise<never>;
    late.catch = () => late;
    return late as never;
  };
  const s = await world({ part: { ready: own } });
  expect(await untaken(() => s.run())).toEqual({ value: failed, reasons: [] });
});

test('a restsOn that gives a rejecting promise gives the fixed line, and its text is nowhere', async () => {
  const s = await world({ part: { restsOn: rejected } });
  await s.run();
  const sha = s.land();
  expect(await untaken(() => s.landed(sha))).toEqual({ value: failed, reasons: [] });
  expect(s.receipts()).toEqual([pickedUp(s)]);
});
