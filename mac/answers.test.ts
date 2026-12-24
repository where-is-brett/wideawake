// The one answers command, run for a made-up case, a tea stall. Its rules are stand-ins that need no signature, so what
// each row shows is that a particular comes from the case. The real rules are held by an adapter's own tests.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
  answerLine, answerMark as realAnswerMark, certificateReason, checkAnswer, landingMarks, parseMark as realParseMark, sessionMark as realSessionMark,
  spoolAnswerOk, spoolSessionOk,
} from '../format/answer-rules.js';
import { base64urlEncode } from '../format/contract.js';
import { madeUpAnswers } from '../package/made-up-answers.ts';
import { answersFor, commandFor, fileAt, messageSets } from './answers.ts';
import type { AnswersCase } from './answers.ts';
import type { Field } from '../format/display.ts';
import { madeUpKey } from '../format/test-p256.ts';
import type { AnswersIO } from './registry.ts';

const ZONE = 'Pacific/Kiritimati';
const HOST = 'stall.example';
const ITEM = 'kettle.q1';
const NOW = new Date('2026-12-03T02:00:00Z');
const D1 = '2026-12-01T01:00:00Z';
const D2 = '2026-12-02T11:00:00Z'; // already the 3rd in the case's zone

const ID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const ulid = (last: string): string => `${'0'.repeat(25)}${last}`;

// ---- the stand-in rules ----

type Answer = { id: string; session: string; item: string; builtFrom: string; day: string; text: string };
type Session = { id: string; key: string };

const exactly = (v: unknown, keys: string[]): v is Record<string, string> =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  Object.keys(v).length === keys.length &&
  keys.every((k) => typeof (v as Record<string, unknown>)[k] === 'string');

const answerOk = (a: unknown): a is Answer =>
  exactly(a, ['id', 'session', 'item', 'builtFrom', 'day', 'text']) &&
  ID_RE.test(a['id']!) &&
  ID_RE.test(a['session']!) &&
  /^[a-z]+\.q\d+$/.test(a['item']!) &&
  /^[0-9a-f]{40}$/.test(a['builtFrom']!) &&
  /^\d{4}-\d{2}-\d{2}$/.test(a['day']!);
const sessionOk = (s: unknown): s is Session => exactly(s, ['id', 'key']) && ID_RE.test(s['id']!);

const sessionMark = (s: Session): string => `Answer-session: ${JSON.stringify(s)}`;
const answerMark = (a: Answer): string => `Answer-tap: ${JSON.stringify(a)}`;

function parseMark(line: string): { name: 'answer'; answer: Answer } | { name: 'session'; session: Session } | null {
  const found = /^(Answer-tap|Answer-session): (\{.*\})$/.exec(line);
  if (found === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(found[2]!);
  } catch {
    return null;
  }
  if (found[1] === 'Answer-tap') return answerOk(value) ? { name: 'answer', answer: value } : null;
  return sessionOk(value) ? { name: 'session', session: value } : null;
}

// ---- a scratch repository and a spool ----

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (label: string): string => {
  const d = mkdtempSync(join(tmpdir(), `wideawake-one-answers-${label}-`));
  made.push(d);
  return d;
};

function git(repo: string, args: string[], date = D1): string {
  const env = { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date };
  return execFileSync('/usr/bin/git', ['-C', repo, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function commit(repo: string, message: string, date = D1): string {
  git(repo, ['commit', '-q', '--allow-empty', '-m', message], date);
  return git(repo, ['rev-parse', 'HEAD']);
}
// A commit that main reaches through a merge, and that is not on its first-parent line.
function onTheSide(repo: string, message: string): string {
  git(repo, ['checkout', '-q', '-b', 'side']);
  const side = commit(repo, message);
  git(repo, ['checkout', '-q', 'main']);
  git(repo, ['merge', '-q', '--no-ff', '-m', 'merge', 'side']);
  return side;
}
function emptyRepo(): string {
  const repo = temp('repo');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.name', 't']);
  git(repo, ['config', 'user.email', 't@example.invalid']);
  return repo;
}

// ---- the made-up case ----

interface Says {
  before?: string[];
  refused?: string; // the reason checkAnswer gives
  barred?: boolean; // wordsFor gives null
  valid?: boolean;
  ref?: (item: string) => string;
  builtOnTheSide?: boolean;
  history?: string; // one more message on main, before the run
  ready?: (input: { repo: string }) => Promise<string | null>;
  placeOf?: (entry: unknown) => string;
  again?: {
    recorded?: (repo: string, commit: string, answer: unknown, entry: unknown) => boolean;
    restsOn?: (repo: string, parent: string, commit: string, items: string[]) => string[];
  };
  entry?: (sha: string, item: string) => unknown; // the entry at a commit; null: does not wait there
  verdict?: (input: Record<string, any>) => string | null; // the reason checkAnswer gives for this input
  words?: (a: Answer) => { answer: string; before: string[] } | 'unread' | null;
  refInMark?: boolean; // the answer's mark carries the reference, so a mark under another reference is another line
  looseIds?: boolean; // the case's own checks do not look at the shape of an id
}

type Checked = { input: Record<string, any>; zone: string };

async function world(says: Says = {}) {
  const repo = emptyRepo();
  commit(repo, 'root');
  const built = says.builtOnTheSide ? onTheSide(repo, 'built') : commit(repo, 'built', D2);
  if (says.history !== undefined) commit(repo, says.history, D2);
  const main = git(repo, ['rev-parse', 'HEAD']);
  const spool = temp('spool');
  const id = ulid('1');
  const session: Session = { id: ulid('2'), key: 'made-up' };
  const answer: Answer = { id, session: session.id, item: ITEM, builtFrom: built, day: '2026-12-03', text: 'Yes' };
  writeFileSync(join(spool, 'answers.json'), JSON.stringify({ answers: [answer], sessions: [session] }));

  const checks: Checked[] = [];
  const certificates: Checked[] = [];
  const entries: [string, string][] = [];
  const keyCalls: [string, string][] = [];
  const wordCalls: [string, string, unknown][] = [];
  const markOf = (a: Answer, ref: string): string => (says.refInMark ? `${answerMark(a)} at ${ref}` : answerMark(a));
  const stall: AnswersCase = {
    ...(says.ready === undefined ? {} : { ready: says.ready }),
    ...(says.placeOf === undefined ? {} : { placeOf: says.placeOf }),
    ...(says.again === undefined ? {} : { again: says.again }),
    project: 'tea-stall',
    zone: ZONE,
    prefix: 'answer-',
    label: 'lines:',
    rules: {
      spoolAnswerOk: says.looseIds ? (a: unknown): a is Answer => exactly(a, ['id', 'session', 'item', 'builtFrom', 'day', 'text']) : answerOk,
      spoolSessionOk: sessionOk,
      sessionMark,
      answerMark: markOf,
      parseMark: says.refInMark ? (line: string) => parseMark(line.replace(/ at [^ {}"]+$/, '')) : parseMark,
      landingMarks: (passes: { answer: Answer; session: Session }[]) => [...new Set(passes.map((p) => sessionMark(p.session))), ...passes.map((p) => answerMark(p.answer))],
      certificateReason: async (_session: unknown, ctx: unknown, _crypto: unknown, zone: string) => {
        certificates.push({ input: ctx as Record<string, any>, zone });
        return null;
      },
      checkAnswer: async (input: unknown, _crypto: unknown, zone: string) => {
        checks.push({ input: input as Record<string, any>, zone });
        const reason = says.verdict === undefined ? says.refused : (says.verdict(input as Record<string, any>) ?? undefined);
        return reason === undefined ? { ok: true as const } : { ok: false as const, reason };
      },
    },
    keys: (inRepo: string, at: string) => {
      keyCalls.push([inRepo, at]);
      return [{ made: 'up' }];
    },
    entryAt: (_repo: string, sha: string, item: string) => {
      entries.push([sha, item]);
      return says.entry === undefined ? { sha, item } : says.entry(sha, item);
    },
    entryValid: () => says.valid ?? true,
    refOf: (item: string) => (says.ref === undefined ? item : says.ref(item)),
    wordsFor: (inRepo: string, at: string, a) => {
      wordCalls.push([inRepo, at, a]);
      if (says.words !== undefined) return says.words(a as Answer) as { answer: string; before: string[] } | null;
      return says.barred ? null : { answer: `By tap, "${(a as Answer).text}"`, before: says.before ?? [] };
    },
  };

  const command = answersFor(stall);
  return {
    repo,
    spool,
    built,
    main,
    id,
    stall,
    checks,
    certificates,
    entries,
    keyCalls,
    wordCalls,
    answer,
    session,
    command,
    marks: [sessionMark(session), markOf(answer, says.ref === undefined ? ITEM : says.ref(ITEM))],
    landedAgain: (sha: string, ids: string[]) => command.landedAgain({ repo, spool, commit: sha, ids, hostname: HOST }),
    run: (now = NOW, nowGiven = false) => command.run({ repo, spool, now, nowGiven, hostname: HOST }),
    land: (lines: string[]) => commit(repo, `landed\n\n${lines.join('\n')}`, D2),
    landed: (sha: string, ids: string[]) => command.landed({ repo, spool, commit: sha, ids }),
    receipts: (): unknown[] => {
      const outbox = join(spool, 'outbox');
      if (!existsSync(outbox)) return [];
      return readdirSync(outbox)
        .sort()
        .flatMap((f) => (JSON.parse(readFileSync(join(outbox, f), 'utf8')) as { receipts: unknown[] }).receipts);
    },
  };
}

const pickedUp = (id: string) => ({ id, state: 'picked-up', commit: null, reason: null });
const notRecorded = (id: string, reason: string) => ({ id, state: 'not-recorded', commit: null, reason });

// ---- the rows ----

test("a pass prints the case's words, label, lines above and marks", async () => {
  const s = await world({ before: ['Said: yes'] });
  expect(await s.run()).toEqual({
    lines: [`pass ${s.id} kettle.q1`, '  Answer: By tap, "Yes"', 'lines:', 'Said: yes', ...s.marks], code: 0,
  });
});

test('landed counts a mark of the case, on the first-parent line', async () => {
  const s = await world();
  const commit = s.land(s.marks);
  expect(s.landed(commit, [s.id])).toEqual({ lines: [], code: 0 });
  expect(s.receipts()).toEqual([{ id: s.id, state: 'landed', commit, reason: null }]);
});

test('landed counts no mark off the first-parent line, and no line the case does not parse', async () => {
  const s = await world();
  const side = onTheSide(s.repo, `landed\n\n${s.marks.join('\n')}`);
  expect(s.landed(side, [s.id])).toEqual({ lines: [`refused ${side}`], code: 1 });
  const other = s.land([`Answer-tap: ${JSON.stringify({ id: s.id })}`]);
  expect(s.landed(other, [s.id])).toEqual({ lines: [`refused ${s.id}`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test("an id on a line that begins with the case's prefix, in any case, counts as used", async () => {
  const counted = ulid('3');
  const not = ulid('4');
  const s = await world({ history: `notes\n\nAnSwEr-note: ${counted}\nother-note: ${not}` });
  await s.run();
  expect(s.checks).toHaveLength(1);
  const used = s.checks[0]!.input['usedIds'] as Set<string>;
  expect([used.has(counted), used.has(not)]).toEqual([true, false]);
});

test('a case that gives no words for an answer refuses it as barred', async () => {
  const s = await world({ barred: true });
  expect(await s.run()).toEqual({ lines: [`not-recorded ${s.id} barred`], code: 0 });
  expect(s.receipts()).toEqual([notRecorded(s.id, 'barred'), pickedUp(s.id)]);
});

test("the case's zone goes to both rules and gives the days", async () => {
  // Half an hour past midnight of the 4th in the case's zone, and still the 3rd in UTC and in the tests' own zone.
  const late = new Date('2026-12-03T10:30:00Z');
  const s = await world({ refused: 'session', history: 'next' });
  expect((await s.run(late, true)).lines[0]).toBe('landing day 2026-12-04 from --now');
  await s.run(late);
  expect(s.checks.map((c) => c.zone)).toEqual([ZONE, ZONE]);
  expect(s.certificates.map((c) => c.zone)).toEqual([ZONE]);
  expect(s.checks[1]!.input['days']).toEqual({ built: '2026-12-03', next: '2026-12-03', landing: '2026-12-04' });
});

test("the case's project, keys and reference are the ones used", async () => {
  const s = await world({ ref: (item) => `stall:${item}` });
  expect((await s.run()).lines[0]).toBe(`pass ${s.id} stall:kettle.q1`);
  expect(s.checks[0]!.input).toMatchObject({ project: 'tea-stall', hostname: HOST, keys: [{ made: 'up' }] });
});

test('the entry is asked for at main and at the commit it was built from', async () => {
  const s = await world({ history: 'next' });
  await s.run();
  expect(s.built).not.toBe(s.main);
  expect(s.entries).toContainEqual([s.main, ITEM]);
  expect(s.entries).toContainEqual([s.built, ITEM]);
  expect(s.checks[0]!.input).toMatchObject({ onMain: true, entryNow: { sha: s.main }, entryAt: { sha: s.built } });
});

test('a commit off the first-parent line is not asked for its entry', async () => {
  const s = await world({ builtOnTheSide: true });
  await s.run();
  expect(s.entries).toContainEqual([s.main, ITEM]);
  expect(s.entries.map(([sha]) => sha)).not.toContain(s.built);
  expect(s.checks[0]!.input).toMatchObject({ onMain: false, entryNow: { sha: s.main }, entryAt: null });
});

test('the case says whether the entry now is well formed, which makes "changed" final or not', async () => {
  const good = await world({ refused: 'changed', valid: true });
  await good.run();
  expect(good.receipts()).toEqual([notRecorded(good.id, 'changed'), pickedUp(good.id)]);
  const bad = await world({ refused: 'changed', valid: false });
  await bad.run();
  expect(bad.receipts()).toEqual([pickedUp(bad.id)]);
});

// ---- the command ----

async function typed(args: string[], home: { repo?: string; host: string | null }) {
  const s = await world();
  const out: string[] = [];
  const err: string[] = [];
  let asked = 0;
  const io: AnswersIO = { spool: s.spool, out: (l) => void out.push(l), err: (l) => void err.push(l) };
  const command = commandFor(() => s.stall, {
    ...(home.repo === undefined ? {} : { repo: s.repo }),
    host: () => {
      asked++;
      return home.host;
    },
  });
  const code = await command(args, io);
  return { code, out, err, asked, written: readdirSync(s.spool), id: s.id };
}

test('with no host the command says so and writes nothing', async () => {
  const r = await typed([], { repo: 'the scratch one', host: null });
  expect(r).toMatchObject({ code: 1, out: [], err: ['no host setting\n'], written: ['answers.json'] });
});

test('with no repository the command says so before it asks for the host', async () => {
  const r = await typed([], { host: null });
  expect(r).toMatchObject({ code: 2, out: [], err: ['wideawake: which repository? Give --repo, or defaultRepo in the adapter\n'], asked: 0, written: ['answers.json'] });
});

test('landed with no repository says where one is set', async () => {
  const r = await typed(['landed', 'a'.repeat(40), ulid('1')], { host: null });
  expect(r).toMatchObject({ code: 2, out: [], err: ['wideawake: which repository? Set defaultRepo in the adapter\n'], asked: 0, written: ['answers.json'] });
});

// ---- what a less careful case may do ----

type World = Awaited<ReturnType<typeof world>>;

// Every file under a folder with its text, and every folder, so that any write shows.
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()) {
    const path = join(dir, name);
    out[name] = statSync(path).isDirectory() ? '(folder)' : readFileSync(path, 'utf8');
  }
  return out;
}

// A second answer of the same session, to another item unless one is named.
const second = (s: World, over: Partial<Answer> = {}): Answer => ({ ...s.answer, id: ulid('5'), item: 'pot.q2', ...over });
const serve = (s: World, answers: unknown[]) => writeFileSync(join(s.spool, 'answers.json'), JSON.stringify({ answers, sessions: [s.session] }));

test("words that cannot be read for now refuse as barred, not for good, and a later run passes the answer", async () => {
  let readable = false;
  const s = await world({ words: () => (readable ? { answer: 'read', before: [] } : 'unread') });
  expect(await s.run()).toEqual({ lines: [`not-recorded ${s.id} barred`], code: 0 });
  expect(s.receipts()).toEqual([pickedUp(s.id)]);
  readable = true;
  expect(await s.run()).toEqual({ lines: [`pass ${s.id} kettle.q1`, '  Answer: read', 'lines:', ...s.marks], code: 0 });
});

test('an answer whose words cannot be read does not take its item', async () => {
  const s = await world({ words: (a) => (a.id === ulid('1') ? 'unread' : { answer: 'read', before: [] }) });
  const other = second(s, { item: ITEM });
  serve(s, [s.answer, other]);
  expect((await s.run()).lines.slice(0, 3)).toEqual([`not-recorded ${s.id} barred`, `pass ${other.id} kettle.q1`, '  Answer: read']);
});

test('a reason that is not a receipt reason prints as signature and is not final', async () => {
  // The session passes its certificate, so a real "signature" would be final here.
  const s = await world({ refused: 'made-up-reason' });
  expect(await s.run()).toEqual({ lines: [`not-recorded ${s.id} signature`], code: 0 });
  expect(s.receipts()).toEqual([pickedUp(s.id)]);
});

test('the used ids are read with the prefix in small letters, whatever letters the case gave it in', async () => {
  const s = await world({ history: `notes\n\nANSWER-note: ${ulid('3')}\nother-note: ${ulid('4')}` });
  const sets = messageSets(s.repo, s.main, { prefix: 'Answer-', rules: { parseMark } });
  expect([...sets.usedIds]).toEqual([ulid('3')]);
});

test('the id of every parsed answer mark is used, also when its line does not begin with the prefix', async () => {
  const s = await world();
  const landed = s.land(s.marks);
  const sets = messageSets(s.repo, landed, { prefix: 'other-', rules: { parseMark } });
  expect([...sets.usedIds]).toEqual([s.id]);
});

test.each([['not-an-id'], ['a'.repeat(26)], [`${'0'.repeat(26)}\nAnswer: made up`]])(
  "an answer whose id has not the shape of an id is skipped, whatever the case's own check says (%j)",
  async (bad) => {
    const s = await world({ looseIds: true });
    serve(s, [{ ...s.answer, id: bad, item: 'pot.q2' }, s.answer]);
    expect(await s.run()).toEqual({ lines: ['skipped answers[0]', `pass ${s.id} kettle.q1`, '  Answer: By tap, "Yes"', 'lines:', ...s.marks], code: 0 });
    expect(s.receipts()).toEqual([pickedUp(s.id)]);
  },
);

test("in the picked file such an id refuses the file, whatever the case's own check says", async () => {
  const s = await world({ looseIds: true });
  writeFileSync(join(s.spool, 'answers-picked.json'), JSON.stringify({ answers: { 'not-an-id': { ...s.answer, id: 'not-an-id' } }, sessions: { [s.session.id]: s.session } }));
  const before = snapshot(s.spool);
  expect(await s.run()).toEqual({ lines: ['refused answers-picked.json'], code: 1 });
  expect(snapshot(s.spool)).toEqual(before);
});

test.each<[string, { answer: string; before: string[] }]>([
  ['a line feed in the answer words', { answer: 'one\ntwo', before: [] }],
  ['a carriage return in the answer words', { answer: 'one\rtwo', before: [] }],
  ['a line feed in a line above', { answer: 'fine', before: ['Said: one\ntwo'] }],
  ['a carriage return in a line above', { answer: 'fine', before: ['Said: one\rtwo'] }],
  ['a line above that is a session mark', { answer: 'fine', before: [`Answer-session: ${JSON.stringify({ id: ulid('7'), key: 'made-up' })}`] }],
  [
    'a line above that is an answer mark',
    { answer: 'fine', before: [`Answer-tap: ${JSON.stringify({ id: ulid('7'), session: ulid('2'), item: ITEM, builtFrom: 'a'.repeat(40), day: '2026-12-03', text: 'No' })}`] },
  ],
])('%s stops the run before anything is written', async (_name, words) => {
  // The second answer is refused for good, so a run that wrote before it looked at the words would leave a receipt.
  const s = await world({ words: () => words, verdict: (input) => (input['answer'].id === ulid('1') ? null : 'kind') });
  serve(s, [s.answer, second(s)]);
  const before = snapshot(s.spool);
  expect(await s.run()).toEqual({ lines: ['refused the landing lines'], code: 1 });
  expect(snapshot(s.spool)).toEqual(before);
});

test('keys, the entry and the words are asked for with the repository, the commit and the item or answer', async () => {
  const s = await world({ history: 'next' });
  await s.run();
  expect(s.keyCalls).toEqual([[s.repo, s.main]]);
  expect(s.wordCalls).toEqual([[s.repo, s.main, s.answer]]);
  expect(s.entries).toContainEqual([s.built, ITEM]);
});

test("a second run after a landing cleans up by the case's reference and marks", async () => {
  const s = await world({ refInMark: true, ref: (item) => `stall:${item}` });
  await s.run();
  const picked = () => JSON.parse(readFileSync(join(s.spool, 'answers-picked.json'), 'utf8')) as { answers: object; sessions: object };
  expect(s.marks[1]).toContain(' at stall:kettle.q1');
  s.land([s.marks[0]!, s.marks[1]!.replace('stall:', 'shop:')]);
  await s.run();
  expect(Object.keys(picked().answers)).toEqual([s.id]);
  s.land(s.marks);
  expect(await s.run()).toEqual({ lines: [], code: 0 });
  expect(picked()).toEqual({ answers: {}, sessions: {} });
});

test('two passes that each have lines above print all of them, above all the marks', async () => {
  const s = await world({ words: (a) => ({ answer: `words of ${a.item}`, before: [`Said of ${a.item}`, `And of ${a.item}`] }) });
  const other = second(s);
  serve(s, [s.answer, other]);
  expect((await s.run()).lines).toEqual([
    `pass ${s.id} kettle.q1`, '  Answer: words of kettle.q1',
    `pass ${other.id} pot.q2`, '  Answer: words of pot.q2',
    'lines:',
    'Said of kettle.q1', 'And of kettle.q1', 'Said of pot.q2', 'And of pot.q2',
    s.marks[0], s.marks[1], `Answer-tap: ${JSON.stringify(other)}`,
  ]);
});

// ---- whether there are keys ----

const NO_KEYS = 'no answer keys on this Mac: /made/up';
const refusedKeys = async () => NO_KEYS;

test('refused keys stop the run before anything is read or written', async () => {
  const s = await world({ ready: refusedKeys });
  writeFileSync(join(s.spool, 'answers.json'), 'not json, which a run that read it would refuse');
  writeFileSync(join(s.spool, 'answers-picked.json'), 'not json either');
  const before = snapshot(s.spool);
  expect(await s.run()).toEqual({ lines: [NO_KEYS], code: 1 });
  expect(snapshot(s.spool)).toEqual(before);
  expect([s.keyCalls, s.entries]).toEqual([[], []]);
});

test('the keys are asked about before the lock', async () => {
  const s = await world({ ready: refusedKeys });
  mkdirSync(join(s.spool, 'answers.lock'));
  expect(await s.run()).toEqual({ lines: [NO_KEYS], code: 1 });
});

test('the keys are asked about before --now is judged', async () => {
  const s = await world({ ready: refusedKeys });
  expect(await s.run(new Date('not a time'), true)).toEqual({ lines: [NO_KEYS], code: 1 });
  expect(await s.run(NOW, true)).toEqual({ lines: [NO_KEYS], code: 1 });
});

test('with keys there the run goes on, and waited for the answer before it read anything', async () => {
  const log: string[] = [];
  let s!: World;
  s = await world({
    ready: async () => {
      await new Promise((done) => setTimeout(done, 20));
      log.push(`ready after ${s.keyCalls.length} reads of keys, lock ${existsSync(join(s.spool, 'answers.lock'))}`);
      return null;
    },
  });
  expect((await s.run()).lines[0]).toBe(`pass ${s.id} kettle.q1`);
  expect(log).toEqual(['ready after 0 reads of keys, lock false']);
});

test('landing again asks about the keys first', async () => {
  const s = await world({ ready: refusedKeys, again: {} });
  const sha = s.land(s.marks);
  const before = snapshot(s.spool);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [NO_KEYS], code: 1 });
  expect(snapshot(s.spool)).toEqual(before);
  expect([s.keyCalls, s.entries, s.checks]).toEqual([[], [], []]);
});

// ---- where a question sits ----

// The entry at each commit sits somewhere else.
const moved: Pick<Says, 'entry' | 'placeOf' | 'history'> = {
  history: 'next',
  entry: (sha, item) => ({ sha, item, place: sha }),
  placeOf: (e) => (e as { place: string }).place,
};

test('a place that differs between built and now is "changed", as final as any "changed"', async () => {
  const good = await world({ ...moved, valid: true });
  expect(await good.run()).toEqual({ lines: [`not-recorded ${good.id} changed`], code: 0 });
  expect(good.receipts()).toEqual([notRecorded(good.id, 'changed'), pickedUp(good.id)]);
  const bad = await world({ ...moved, valid: false });
  expect(await bad.run()).toEqual({ lines: [`not-recorded ${bad.id} changed`], code: 0 });
  expect(bad.receipts()).toEqual([pickedUp(bad.id)]);
});

test('the place is what placeOf gives and nothing else of the entry', async () => {
  // The two entries differ in their commit; the place is the same.
  const s = await world({ history: 'next', entry: (sha, item) => ({ sha, item, place: 'shelf' }), placeOf: (e) => (e as { place: string }).place });
  expect((await s.run()).lines[0]).toBe(`pass ${s.id} kettle.q1`);
});

test('a refusal of the checks keeps its reason when the place differs too', async () => {
  const s = await world({ ...moved, refused: 'session' });
  expect((await s.run()).lines).toEqual([`not-recorded ${s.id} session`]);
});

test('the place is compared only when both entries are there', async () => {
  // checkAnswer is a stand-in that says ok; placeOf throws if it is handed nothing.
  let built = '';
  const s = await world({
    history: 'next',
    entry: (sha, item) => (sha === built ? null : { sha, item, place: 'shelf' }),
    placeOf: (e) => (e as { place: string }).place,
  });
  built = s.built;
  expect((await s.run()).lines[0]).toBe(`pass ${s.id} kettle.q1`);
});

test('an answer refused for its place does not take its item', async () => {
  // The first answer was built where the question sat elsewhere; the second was built from main.
  let old = '';
  const s = await world({ history: 'next', entry: (sha, item) => ({ sha, item, place: sha === old ? 'floor' : 'shelf' }), placeOf: (e) => (e as { place: string }).place });
  old = s.built;
  const other = second(s, { item: ITEM, builtFrom: s.main });
  serve(s, [s.answer, other]);
  expect((await s.run()).lines.slice(0, 2)).toEqual([`not-recorded ${s.id} changed`, `pass ${other.id} kettle.q1`]);
});

// ---- landing again, the stand-in case: what the checks are given ----

const sessionLineOf = (id: string): string => sessionMark({ id, key: 'made-up' });

test('landing again gives the checks what stood just before the commit, and the answer the commit carries', async () => {
  const s = await world({ again: {} });
  const earlierSession = ulid('6');
  const between = commit(s.repo, `notes\n\nanswer-note: ${ulid('3')}\n${sessionLineOf(earlierSession)}`, '2026-12-04T11:00:00Z');
  // The commit carries another text than the spool holds.
  const carried = { ...s.answer, text: 'As landed' };
  const landing = commit(s.repo, `landed\n\nanswer-note: ${ulid('4')}\n${s.marks[0]}\n${answerMark(carried)}`, '2026-12-06T11:00:00Z');
  commit(s.repo, `later\n\nanswer-note: ${ulid('7')}\n${sessionLineOf(ulid('8'))}`, '2026-12-09T11:00:00Z');

  expect(await s.landedAgain(landing, [s.id])).toEqual({ lines: [], code: 0 });
  expect(s.receipts()).toEqual([{ id: s.id, state: 'landed', commit: landing, reason: null }]);
  expect(s.checks).toHaveLength(1);
  const { input, zone } = s.checks[0]!;
  expect(zone).toBe(ZONE);
  expect(input).toEqual({
    answer: carried,
    session: s.session,
    project: 'tea-stall',
    hostname: HOST,
    keys: [{ made: 'up' }],
    entryNow: { sha: between, item: ITEM },
    entryAt: { sha: s.built, item: ITEM },
    onMain: true,
    days: { built: '2026-12-03', next: '2026-12-05', landing: '2026-12-07' },
    // The session line begins with the prefix, so its id is in the wide set too.
    usedIds: new Set([ulid('3'), earlierSession]),
    sessionsOnMain: new Map([[earlierSession, sessionLineOf(earlierSession)]]),
  });
  expect(s.keyCalls).toEqual([[s.repo, between]]);
});

test('built from the parent itself, there is no next day, and the commit is judged by its own day', async () => {
  const s = await world({ again: {} });
  const landing = commit(s.repo, `landed\n\n${s.marks.join('\n')}`, '2026-12-06T11:00:00Z');
  expect(await s.landedAgain(landing, [s.id])).toEqual({ lines: [], code: 0 });
  expect(s.checks[0]!.input['days']).toEqual({ built: '2026-12-03', next: null, landing: '2026-12-07' });
});

test('a landing by a merge is checked against its first parent', async () => {
  const s = await world({ again: {} });
  git(s.repo, ['checkout', '-q', '-b', 'side']);
  commit(s.repo, `side\n\nanswer-note: ${ulid('3')}`, D2);
  git(s.repo, ['checkout', '-q', 'main']);
  git(s.repo, ['merge', '-q', '--no-ff', '-m', `landed\n\n${s.marks.join('\n')}`, 'side'], D2);
  const landing = git(s.repo, ['rev-parse', 'HEAD']);
  expect(await s.landedAgain(landing, [s.id])).toEqual({ lines: [], code: 0 });
  expect(s.checks[0]!.input['entryNow']).toEqual({ sha: s.built, item: ITEM });
  expect([...(s.checks[0]!.input['usedIds'] as Set<string>)]).toEqual([]);
});

test('a session line on the history before the commit serves; one that comes later does not', async () => {
  const s = await world({ again: {} });
  commit(s.repo, `an earlier landing\n\n${s.marks[0]}`, D2);
  const landing = commit(s.repo, `landed\n\n${s.marks[1]}`, D2);
  expect(await s.landedAgain(landing, [s.id])).toEqual({ lines: [], code: 0 });
  expect(s.checks[0]!.input['session']).toEqual(s.session);

  const late = await world({ again: {} });
  const bare = commit(late.repo, `landed\n\n${late.marks[1]}`, D2);
  commit(late.repo, `too late\n\n${late.marks[0]}`, D2);
  expect(await late.landedAgain(bare, [late.id])).toEqual({ lines: [`refused ${late.id} session`], code: 1 });
  expect(late.receipts()).toEqual([]);
});

test('an item answered already in a commit after the built one refuses the landing as answered', async () => {
  const s = await world({ again: {} });
  const first = second(s, { item: ITEM });
  commit(s.repo, `the first answer\n\n${answerMark(first)}`, D2);
  const landing = commit(s.repo, `landed\n\n${s.marks.join('\n')}`, D2);
  expect(await s.landedAgain(landing, [s.id])).toEqual({ lines: [`refused ${s.id} answered`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test('landing again compares the place too', async () => {
  const s = await world({ ...moved, again: {} });
  const landing = s.land(s.marks);
  expect(await s.landedAgain(landing, [s.id])).toEqual({ lines: [`refused ${s.id} changed`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test('a refused answer gets no receipt, the good one beside it does, and an unmarked id is refused as before', async () => {
  const s = await world({ again: {}, verdict: (input) => (input['answer'].id === ulid('1') ? 'made-up-reason' : null) });
  const other = second(s);
  const landing = s.land([...s.marks, answerMark(other)]);
  expect(await s.landedAgain(landing, [s.id, other.id, ulid('9')])).toEqual({ lines: [`refused ${s.id} signature`, `refused ${ulid('9')}`], code: 1 });
  expect(s.receipts()).toEqual([{ id: other.id, state: 'landed', commit: landing, reason: null }]);
});

test('a line of restsOn is printed after the refusals and stops every receipt of the commit', async () => {
  const asked: unknown[][] = [];
  const s = await world({
    again: {
      restsOn: (...args) => {
        asked.push(args);
        return ['plan made-up one', 'plan made-up two'];
      },
    },
    verdict: (input) => (input['answer'].id === ulid('1') ? 'changed' : null),
  });
  const other = second(s);
  const landing = s.land([...s.marks, answerMark(other)]);
  expect(await s.landedAgain(landing, [s.id, other.id])).toEqual({
    lines: [`refused ${s.id} changed`, `refused ${landing} also rests on these words: plan made-up one`, `refused ${landing} also rests on these words: plan made-up two`],
    code: 1,
  });
  expect(asked).toEqual([[s.repo, s.built, landing, [ITEM, 'pot.q2']]]);
  expect(s.receipts()).toEqual([]);
});

test('a restsOn line alone, every answer good, still writes no receipt', async () => {
  const s = await world({ again: { restsOn: () => ['plan made-up one'] } });
  const landing = s.land(s.marks);
  expect(await s.landedAgain(landing, [s.id])).toEqual({ lines: [`refused ${landing} also rests on these words: plan made-up one`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test('a restsOn that gives no line changes nothing', async () => {
  const s = await world({ again: { restsOn: () => [] } });
  const landing = s.land(s.marks);
  expect(await s.landedAgain(landing, [s.id])).toEqual({ lines: [], code: 0 });
  expect(s.receipts()).toEqual([{ id: s.id, state: 'landed', commit: landing, reason: null }]);
});

// ---- the marks nobody named ----

const landedOnly = (id: string, sha: string) => ({ id, state: 'landed', commit: sha, reason: null });
const badIds = (...ids: string[]) => ({ again: {}, verdict: (input: Record<string, any>) => (ids.includes(input['answer'].id) ? 'made-up-reason' : null) });

test('a made-up mark nobody named is checked too: refused, though restsOn counted its item, and the named one keeps its receipt', async () => {
  const asked: string[][] = [];
  const s = await world({ verdict: badIds(ulid('5')).verdict, again: { restsOn: (...args) => (asked.push(args[3]), []) } });
  const madeUp = second(s);
  const landing = s.land([...s.marks, answerMark(madeUp)]);
  expect(await s.landedAgain(landing, [s.id])).toEqual({ lines: [`refused ${madeUp.id} signature`], code: 1 });
  expect(asked).toEqual([[ITEM, 'pot.q2']]);
  expect(s.receipts()).toEqual([landedOnly(s.id, landing)]);
});

test('the named ids come first as given, then the others in the order of the message', async () => {
  const s = await world(badIds(ulid('5'), ulid('6'), ulid('7')));
  const marks = [second(s, { id: ulid('6'), item: 'cup.q1' }), second(s, { id: ulid('7'), item: 'jar.q1' }), second(s)].map(answerMark);
  const landing = s.land([...s.marks, ...marks]);
  expect(await s.landedAgain(landing, [ulid('9'), ulid('5')])).toEqual({
    lines: [`refused ${ulid('9')}`, `refused ${ulid('5')} signature`, `refused ${ulid('6')} signature`, `refused ${ulid('7')} signature`],
    code: 1,
  });
});

test('a mark nobody named that the record of refusals holds is refused with its reason', async () => {
  const s = await world({ again: {} });
  const other = second(s);
  writeFileSync(join(s.spool, 'answers-refused.json'), JSON.stringify({ [other.id]: 'kind' }));
  const landing = s.land([...s.marks, answerMark(other)]);
  expect(await s.landedAgain(landing, [s.id])).toEqual({ lines: [`refused ${other.id} kind`], code: 1 });
});

test('an unnamed id with a mark for the named item and one for another is named', async () => {
  const s = await world({ again: {} });
  const sha = s.land([...s.marks, answerMark(second(s, { item: ITEM })), answerMark(second(s))]);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [`refused ${s.id} answered`, `refused ${ulid('5')} answered`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test('two unnamed ids for one item nobody named are both printed, and the good named one keeps its receipt', async () => {
  const s = await world({ again: {} });
  const sha = s.land([...s.marks, answerMark(second(s, { id: ulid('6') })), answerMark(second(s, { id: ulid('7') }))]);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [`refused ${ulid('6')} answered`, `refused ${ulid('7')} answered`], code: 1 });
  expect(s.receipts()).toEqual([landedOnly(s.id, sha)]);
});

test('a good answer nobody named says nothing and gets no receipt', async () => {
  const s = await world({ again: {} });
  const landing = s.land([...s.marks, answerMark(second(s))]);
  expect(await s.landedAgain(landing, [s.id])).toEqual({ lines: [], code: 0 });
  expect(s.receipts()).toEqual([landedOnly(s.id, landing)]);
});

test('two answers in one commit, landed one call each: both accepted', async () => {
  const s = await world({ again: {} });
  const other = second(s);
  const landing = s.land([...s.marks, answerMark(other)]);
  expect(await s.landedAgain(landing, [s.id])).toEqual({ lines: [], code: 0 });
  expect(await s.landedAgain(landing, [other.id])).toEqual({ lines: [], code: 0 });
  expect(s.receipts()).toEqual([landedOnly(s.id, landing), landedOnly(other.id, landing)]);
});

test('landing again refuses a commit off the first-parent line, and every id of a commit with no parent', async () => {
  const s = await world({ again: {} });
  const side = onTheSide(s.repo, `landed\n\n${s.marks.join('\n')}`);
  expect(await s.landedAgain(side, [s.id])).toEqual({ lines: [`refused ${side}`], code: 1 });

  const repo = emptyRepo();
  const root = commit(repo, `landed\n\n${s.marks.join('\n')}`);
  expect(await s.command.landedAgain({ repo, spool: s.spool, commit: root, ids: [s.id, ulid('9')], hostname: HOST })).toEqual({
    lines: [`refused ${s.id} not-on-main`, `refused ${ulid('9')} not-on-main`],
    code: 1,
  });
  expect(s.receipts()).toEqual([]);
});

test('landing again writes nothing through an outbox that is a link', async () => {
  const s = await world({ again: {} });
  const elsewhere = temp('elsewhere');
  symlinkSync(elsewhere, join(s.spool, 'outbox'));
  const landing = s.land(s.marks);
  expect(await s.landedAgain(landing, [s.id])).toEqual({ lines: ['refused outbox'], code: 1 });
  expect(readdirSync(elsewhere)).toEqual([]);
});

// ---- the command, for a case that checks a landing again ----

async function commanded(says: Says, host: string | null = HOST) {
  const s = await world(says);
  let asked = 0;
  const command = commandFor(() => s.stall, {
    repo: s.repo,
    host: () => {
      asked++;
      return host;
    },
  });
  return {
    s,
    asked: () => asked,
    type: async (args: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await command(args, { spool: s.spool, out: (l) => void out.push(l), err: (l) => void err.push(l) });
      return { code, out, err };
    },
  };
}

test('for a case that checks again, "landed" runs the checks with the host of this Mac', async () => {
  const c = await commanded({ again: {}, refused: 'changed' });
  const landing = c.s.land(c.s.marks);
  expect(await c.type(['landed', landing, c.s.id])).toEqual({ code: 1, out: [`refused ${c.s.id} changed\n`], err: [] });
  expect(c.s.checks[0]!.input['hostname']).toBe(HOST);
});

test('for a case that checks again, "landed" with no host says so and writes nothing', async () => {
  const c = await commanded({ again: {} }, null);
  const landing = c.s.land(c.s.marks);
  expect(await c.type(['landed', landing, c.s.id])).toEqual({ code: 1, out: [], err: ['no host setting\n'] });
  expect(c.s.receipts()).toEqual([]);
});

test('for a case that does not check again, "landed" asks for no host', async () => {
  const c = await commanded({}, null);
  const landing = c.s.land(c.s.marks);
  expect(await c.type(['landed', landing, c.s.id])).toEqual({ code: 0, out: [], err: [] });
  expect(c.asked()).toBe(0);
});

test('"landed" asks about the keys', async () => {
  const c = await commanded({ again: {}, ready: refusedKeys });
  const landing = c.s.land(c.s.marks);
  expect(await c.type(['landed', landing, c.s.id])).toEqual({ code: 1, out: [`${NO_KEYS}\n`], err: [] });
  expect(c.s.receipts()).toEqual([]);
});

test('a keys question that fails ends the command as any error does, with nothing written', async () => {
  const c = await commanded({
    again: {},
    ready: async () => {
      throw new Error('made-up failure, never printed');
    },
  });
  const landing = c.s.land(c.s.marks);
  const failed = { code: 1, out: [], err: ['wideawake answers failed\n'] };
  expect(await c.type([])).toEqual(failed);
  expect(await c.type(['landed', landing, c.s.id])).toEqual(failed);
  expect(readdirSync(c.s.spool)).toEqual(['answers.json']);
});

// ---- the real rules and real signatures ----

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
type Entry = { item: string; fields: { name: string; text: string }[]; place?: string };
const ENTRY: Entry = { item: ITEM, fields: FIELDS };
const reworded: Entry = { item: ITEM, fields: FIELDS.map((f) => (f.name === 'question' ? { ...f, text: 'Another one?' } : f)) };

// The case's records: one file of one entry. A commit that changes it goes straight onto main.
function commitEntry(repo: string, entry: Entry, date = D2): string {
  writeFileSync(join(repo, 'question.json'), JSON.stringify(entry));
  git(repo, ['add', 'question.json']);
  return commit(repo, 'question', date);
}

async function real(says: { entry?: Entry; restsOn?: () => string[] } = {}) {
  const repo = emptyRepo();
  commit(repo, 'root');
  const built = commitEntry(repo, says.entry ?? ENTRY);
  const signed = await madeUpAnswers({ project: 'tea-stall', item: ITEM, fields: FIELDS, hostname: HOST, builtFrom: built });
  const [answer] = signed.answers;
  const [session] = signed.sessions;
  const spool = temp('spool');
  writeFileSync(join(spool, 'answers.json'), JSON.stringify({ answers: signed.answers, sessions: signed.sessions }));
  const of: AnswersCase = {
    project: 'tea-stall',
    zone: ZONE,
    prefix: 'answer-',
    label: 'lines:',
    rules: { spoolAnswerOk, spoolSessionOk, sessionMark: realSessionMark, answerMark: realAnswerMark, parseMark: realParseMark, landingMarks, certificateReason, checkAnswer } as unknown as AnswersCase['rules'],
    keys: () => [{ spki: base64urlEncode(signed.passkey.spki), from: '2026-01-01', until: null }],
    entryAt: (inRepo, sha) => {
      const text = fileAt(inRepo, sha, 'question.json');
      return text === null ? null : (JSON.parse(text) as Entry);
    },
    entryValid: () => true,
    refOf: (item) => item,
    wordsFor: (_repo, _main, a) => ({ answer: answerLine(a)!, before: ['Said: yes'] }),
    placeOf: (e) => (e as Entry).place ?? '',
    again: says.restsOn === undefined ? {} : { restsOn: says.restsOn },
  };
  const command = answersFor(of);
  const marks = [realSessionMark(session as never)!, realAnswerMark(answer, ITEM)!];
  const run = () => command.run({ repo, spool, now: NOW, nowGiven: false, hostname: HOST });
  const passed = { lines: [`pass ${answer!.id} ${ITEM}`, `  Answer: ${answerLine(answer)}`, 'lines:', 'Said: yes', ...marks], code: 0 };
  return {
    repo,
    spool,
    of,
    id: answer!.id,
    marks,
    run,
    passed,
    land: (lines: string[] = marks, date = D2) => commit(repo, `landed\n\nSaid: yes\n${lines.join('\n')}`, date),
    landedAgain: (sha: string) => command.landedAgain({ repo, spool, commit: sha, ids: [answer!.id], hostname: HOST }),
    receipts: (): { state: string }[] => {
      const outbox = join(spool, 'outbox');
      if (!existsSync(outbox)) return [];
      return readdirSync(outbox)
        .sort()
        .flatMap((f) => (JSON.parse(readFileSync(join(outbox, f), 'utf8')) as { receipts: { state: string }[] }).receipts);
    },
  };
}

test('real rules: a good answer prints its pass, and the landing gets a receipt', async () => {
  const s = await real();
  expect(await s.run()).toEqual(s.passed);
  const sha = s.land();
  expect(await s.landedAgain(sha)).toEqual({ lines: [], code: 0 });
  expect(s.receipts()).toEqual([pickedUp(s.id), { id: s.id, state: 'landed', commit: sha, reason: null }]);
});

test('real rules: the same through the command', async () => {
  const s = await real();
  const command = commandFor(() => s.of, { repo: s.repo, host: () => HOST });
  const out: string[] = [];
  const io: AnswersIO = { spool: s.spool, out: (l) => void out.push(l), err: (l) => void out.push(l) };
  expect(await command(['--now', '2026-12-03T02:00:00Z'], io)).toBe(0);
  expect(out).toEqual(['landing day 2026-12-03 from --now', ...s.passed.lines].map((l) => `${l}\n`));
  out.length = 0;
  const sha = s.land();
  expect(await command(['landed', sha, s.id], io)).toBe(0);
  expect(out).toEqual([]);
  expect(s.receipts()).toContainEqual({ id: s.id, state: 'landed', commit: sha, reason: null });
});

test('real rules: the question changed on main after the pass, before the landing', async () => {
  const s = await real();
  expect(await s.run()).toEqual(s.passed);
  commitEntry(s.repo, reworded);
  expect(await s.landedAgain(s.land())).toEqual({ lines: [`refused ${s.id} changed`], code: 1 });
  expect(s.receipts()).toEqual([pickedUp(s.id)]);
});

test('real rules: an entry with a place passes, the place being unsigned', async () => {
  const s = await real({ entry: { ...ENTRY, place: 'shelf' } });
  expect(await s.run()).toEqual(s.passed);
  expect(await s.landedAgain(s.land())).toEqual({ lines: [], code: 0 });
});

test('real rules: a place that changed before the run is "changed"', async () => {
  const s = await real({ entry: { ...ENTRY, place: 'shelf' } });
  commitEntry(s.repo, { ...ENTRY, place: 'floor' });
  expect(await s.run()).toEqual({ lines: [`not-recorded ${s.id} changed`], code: 0 });
});

test('real rules: a place that changed after the pass, before the landing, is "changed"', async () => {
  const s = await real({ entry: { ...ENTRY, place: 'shelf' } });
  expect(await s.run()).toEqual(s.passed);
  commitEntry(s.repo, { ...ENTRY, place: 'floor' });
  expect(await s.landedAgain(s.land())).toEqual({ lines: [`refused ${s.id} changed`], code: 1 });
  expect(s.receipts()).toEqual([pickedUp(s.id)]);
});

test('real rules: a line of restsOn is printed and no receipt is written', async () => {
  const s = await real({ restsOn: () => ['plan made-up one'] });
  expect(await s.run()).toEqual(s.passed);
  const sha = s.land();
  expect(await s.landedAgain(sha)).toEqual({ lines: [`refused ${sha} also rests on these words: plan made-up one`], code: 1 });
  expect(s.receipts()).toEqual([pickedUp(s.id)]);
});

test('real rules: a landing is taken after a second run has cleaned the picked file', async () => {
  const s = await real();
  expect(await s.run()).toEqual(s.passed);
  const sha = s.land();
  expect(await s.run()).toEqual({ lines: [`not confirmed ${s.id} ${sha}`], code: 0 });
  expect(JSON.parse(readFileSync(join(s.spool, 'answers-picked.json'), 'utf8'))).toEqual({ answers: {}, sessions: {} });
  expect(await s.landedAgain(sha)).toEqual({ lines: [], code: 0 });
  expect(s.receipts()).toContainEqual({ id: s.id, state: 'landed', commit: sha, reason: null });
});

test('real rules: an id used on main before the commit is "answered"', async () => {
  const s = await real();
  commit(s.repo, `notes\n\nanswer-note: ${s.id}`, D2);
  expect(await s.landedAgain(s.land())).toEqual({ lines: [`refused ${s.id} answered`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test('real rules: a commit long after the answer is "too-old" by its own day', async () => {
  const s = await real();
  expect(await s.landedAgain(s.land(s.marks, '2026-12-20T01:00:00Z'))).toEqual({ lines: [`refused ${s.id} too-old`], code: 1 });
});

test('real rules: an answer mark with no session line anywhere before it is "session"', async () => {
  const s = await real();
  expect(await s.landedAgain(s.land([s.marks[1]!]))).toEqual({ lines: [`refused ${s.id} session`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test('real rules: landing again refuses a shallow clone', async () => {
  const s = await real();
  const sha = s.land();
  writeFileSync(join(s.repo, '.git', 'shallow'), `${sha}\n`);
  expect(await s.landedAgain(sha)).toEqual({ lines: ['cannot read the repository: it is shallow, run git fetch --unshallow'], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test('real rules: landing again refuses a main that is a symbolic ref', async () => {
  const s = await real();
  const sha = s.land();
  git(s.repo, ['branch', 'other']);
  git(s.repo, ['symbolic-ref', 'refs/heads/main', 'refs/heads/other']);
  expect(await s.landedAgain(sha)).toEqual({ lines: ['cannot read the repository'], code: 1 });
  expect(s.receipts()).toEqual([]);
});

// ---- the second check asks all that the first one asks ----

const landedReceipt = (id: string, sha: string) => ({ id, state: 'landed', commit: sha, reason: null });

test.each<[string, (s: World, other: Answer) => string[]]>([
  ['in the order of the message', (s, other) => [s.id, other.id]],
  ['in the other order', (s, other) => [other.id, s.id]],
])('two answers to one item in one commit are both refused as answered, named %s', async (_name, named) => {
  const s = await world({ again: {} });
  const other = second(s, { item: ITEM });
  const sha = s.land([...s.marks, answerMark(other)]);
  const ids = named(s, other);
  expect(await s.landedAgain(sha, ids)).toEqual({ lines: ids.map((id) => `refused ${id} answered`), code: 1 });
  expect(s.receipts()).toEqual([]);
});

test.each<[string, boolean]>([
  ['the first mark', true],
  ['the second mark', false],
])('naming only %s of two answers to one item does not hide the other', async (_name, first) => {
  const s = await world({ again: {} });
  const other = second(s, { item: ITEM });
  const sha = s.land([...s.marks, answerMark(other)]);
  const id = first ? s.id : other.id;
  expect(await s.landedAgain(sha, [id])).toEqual({ lines: [`refused ${id} answered`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test('a mark for the same item counts also when it would not pass itself', async () => {
  const s = await world({ again: {} });
  // Its session has no line anywhere.
  const other = second(s, { item: ITEM, session: ulid('6') });
  const sha = s.land([...s.marks, answerMark(other)]);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [`refused ${s.id} answered`], code: 1 });
});

test('of three marks, two for one item, the third still gets its receipt', async () => {
  const s = await world({ again: {} });
  const clash = second(s, { item: ITEM });
  const alone = second(s, { id: ulid('7') });
  const sha = s.land([...s.marks, answerMark(clash), answerMark(alone)]);
  expect(await s.landedAgain(sha, [s.id, clash.id, alone.id])).toEqual({ lines: [`refused ${s.id} answered`, `refused ${clash.id} answered`], code: 1 });
  expect(s.receipts()).toEqual([landedReceipt(alone.id, sha)]);
});

test('landing again asks for the reference again', async () => {
  const s = await world({ again: {} });
  s.stall.refOf = () => null;
  const sha = s.land(s.marks);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [`refused ${s.id} not-waiting`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test.each<[string, null | 'unread']>([
  ['that do not fit', null],
  ['that cannot be read', 'unread'],
])('landing again asks for the words again, and words %s are barred', async (_name, words) => {
  const s = await world({ again: {}, words: () => words });
  const sha = s.land(s.marks);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [`refused ${s.id} barred`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test('the words are asked for at the parent, for the answer the commit carries', async () => {
  const s = await world({ again: {} });
  const between = commit(s.repo, 'between', D2);
  const carried = { ...s.answer, text: 'As landed' };
  const sha = s.land([s.marks[0]!, answerMark(carried)]);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [], code: 0 });
  expect(s.wordCalls).toEqual([[s.repo, between, carried]]);
});

const ABOVE = ['Said: yes', 'And: more'];

test.each<[string, string[]]>([
  ['both are missing', []],
  ['one is missing', ['Said: yes']],
  ['one is only the start of a longer line', ['Said: yes', 'And: more, and more']],
])('the lines above must be lines of the message: %s', async (_name, held) => {
  const s = await world({ again: {}, before: ABOVE });
  const sha = s.land([...held, ...s.marks]);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [`refused ${s.id} words missing`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test('with the lines above in the message the landing is accepted', async () => {
  const s = await world({ again: {}, before: ABOVE });
  const sha = s.land([...ABOVE, ...s.marks]);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [], code: 0 });
  expect(s.receipts()).toEqual([landedReceipt(s.id, sha)]);
});

test.each<[string, boolean]>([
  ['false refuses as not signed', false],
  ['true accepts', true],
])('recorded is asked with the repository, the commit, the carried answer and the entry at the parent: %s', async (_name, holds) => {
  const asked: unknown[][] = [];
  const s = await world({
    again: {
      recorded: (...args) => {
        asked.push(args);
        return holds;
      },
    },
  });
  const between = commit(s.repo, 'between', D2);
  const carried = { ...s.answer, text: 'As landed' };
  const sha = s.land([s.marks[0]!, answerMark(carried)]);
  expect(await s.landedAgain(sha, [s.id])).toEqual(holds ? { lines: [], code: 0 } : { lines: [`refused ${s.id} not as signed`], code: 1 });
  expect(asked).toEqual([[s.repo, sha, carried, { sha: between, item: ITEM }]]);
  expect(s.receipts()).toEqual(holds ? [landedReceipt(s.id, sha)] : []);
});

// Two checks that would each fail: the earlier one gives the line.
type Fails = { says?: Says; noRef?: boolean; clash?: boolean; line: string };
test.each<[string, Fails]>([
  ['another mark for the item, before the checks', { says: { refused: 'changed' }, clash: true, line: 'answered' }],
  ['the checks, before the reference', { says: { refused: 'kind' }, noRef: true, line: 'kind' }],
  ['the place, before the words', { says: { ...moved, words: () => null }, line: 'changed' }],
  ['the reference, before the words', { says: { words: () => null }, noRef: true, line: 'not-waiting' }],
  ['the words, before what is recorded', { says: { words: () => 'unread', again: { recorded: () => false } }, line: 'barred' }],
  ['the lines above, before what is recorded', { says: { before: ABOVE, again: { recorded: () => false } }, line: 'words missing' }],
])('%s', async (_name, fails) => {
  const s = await world({ again: {}, ...fails.says });
  if (fails.noRef) s.stall.refOf = () => null;
  const more = fails.clash ? [answerMark(second(s, { item: ITEM }))] : [];
  const sha = s.land([...s.marks, ...more]);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [`refused ${s.id} ${fails.line}`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test('a line of restsOn is printed with its control characters written out', async () => {
  const s = await world({ again: { restsOn: () => [`plan ${String.fromCharCode(27)}[2Jhidden`, `plan one${String.fromCharCode(10)}two`] } });
  const sha = s.land(s.marks);
  const written = (code: string): string => `${String.fromCharCode(92)}u{${code}}`;
  expect(await s.landedAgain(sha, [s.id])).toEqual({
    lines: [`refused ${sha} also rests on these words: plan ${written('1b')}[2Jhidden`, `refused ${sha} also rests on these words: plan one${written('a')}two`],
    code: 1,
  });
});

test.each<[string]>([['ANSWER-note: made up'], ['Answer-made-up']])(
  'a line above that begins with the prefix stops the run, parsed or not (%s)',
  async (line) => {
    const s = await world({ before: ['Said: yes', line] });
    const before = snapshot(s.spool);
    expect(await s.run()).toEqual({ lines: ['refused the landing lines'], code: 1 });
    expect(snapshot(s.spool)).toEqual(before);
  },
);

// ---- the picked file, the lock, and a landing that was not confirmed ----

const LOCKED = 'another wideawake answers run holds the lock; a lock left by a crash is removed by hand by the lead';
const pickedIds = (spool: string): string[] => Object.keys((JSON.parse(readFileSync(join(spool, 'answers-picked.json'), 'utf8')) as { answers: object }).answers);

test('an accepted landing takes the answer out of the picked file, and the next run says nothing', async () => {
  const s = await world({ again: {} });
  const other = second(s);
  serve(s, [s.answer, other]);
  await s.run();
  const sha = s.land([...s.marks, answerMark(other)]);
  expect(await s.landedAgain(sha, [s.id, other.id])).toEqual({ lines: [], code: 0 });
  expect(pickedIds(s.spool)).toEqual([]);
  expect(await s.run()).toEqual({ lines: [], code: 0 });
  expect(s.receipts()).toContainEqual(landedReceipt(s.id, sha));
});

test('a refused landing leaves the answer picked, and the next run says once that it was not confirmed', async () => {
  let refuse = false;
  const s = await world({ again: {}, verdict: () => (refuse ? 'changed' : null) });
  await s.run();
  refuse = true;
  const sha = s.land(s.marks);
  commit(s.repo, 'later', D2);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [`refused ${s.id} changed`], code: 1 });
  expect(pickedIds(s.spool)).toEqual([s.id]);
  expect(await s.run()).toEqual({ lines: [`not confirmed ${s.id} ${sha}`], code: 0 });
  expect(await s.run()).toEqual({ lines: [], code: 0 });
  expect(s.receipts()).toEqual([pickedUp(s.id)]);
});

test('of two landed answers, only the one never named is not confirmed', async () => {
  const s = await world({ again: {} });
  const other = second(s);
  serve(s, [s.answer, other]);
  await s.run();
  const sha = s.land([...s.marks, answerMark(other)]);
  commit(s.repo, 'later', D2);
  await s.landedAgain(sha, [s.id]);
  expect(await s.run()).toEqual({ lines: [`not confirmed ${other.id} ${sha}`], code: 0 });
  expect(await s.run()).toEqual({ lines: [], code: 0 });
  expect(s.receipts().filter((r) => (r as { state: string }).state === 'not-recorded')).toEqual([]);
});

test('for a case that does not check again, the next run after a landing says nothing', async () => {
  const s = await world();
  await s.run();
  s.land(s.marks);
  expect(await s.run()).toEqual({ lines: [], code: 0 });
});

test('landing again while the lock is held says so and writes nothing', async () => {
  const s = await world({ again: {} });
  await s.run();
  const sha = s.land(s.marks);
  mkdirSync(join(s.spool, 'answers.lock'));
  const before = snapshot(s.spool);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [LOCKED], code: 1 });
  expect(snapshot(s.spool)).toEqual(before);
});

test.each<[string, string | null | Error]>([
  ['passed', null],
  ['was refused', 'changed'],
  ['threw', new Error('made-up failure')],
])('the lock is held while a landing is checked, and gone after one that %s', async (_name, outcome) => {
  const held: boolean[] = [];
  let spool = '';
  const s = await world({
    again: {},
    verdict: () => {
      held.push(existsSync(join(spool, 'answers.lock')));
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
  });
  spool = s.spool;
  const sha = s.land(s.marks);
  const landing = s.landedAgain(sha, [s.id]);
  if (outcome instanceof Error) await expect(landing).rejects.toBe(outcome);
  else expect((await landing).code).toBe(outcome === null ? 0 : 1);
  expect(held).toEqual([true]);
  expect(existsSync(join(spool, 'answers.lock'))).toBe(false);
});

test('a picked file that is refused stops landing again before any receipt', async () => {
  const s = await world({ again: {} });
  const sha = s.land(s.marks);
  writeFileSync(join(s.spool, 'answers-picked.json'), 'not json');
  const before = snapshot(s.spool);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: ['refused answers-picked.json'], code: 1 });
  expect(snapshot(s.spool)).toEqual(before);
});

// ---- marks that disagree, and checks that throw ----

test.each<[string, boolean]>([
  ['before', true],
  ['after', false],
])('two different session lines for one id in the message give "session", the other one %s', async (_name, first) => {
  const s = await world({ again: {} });
  const other = sessionMark({ ...s.session, key: 'another' });
  const sha = s.land(first ? [other, ...s.marks] : [...s.marks, other]);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [`refused ${s.id} session`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test('real rules: a session line unlike the one in history is "session"', async () => {
  const s = await real();
  const held = realParseMark(s.marks[0]!) as { session: Record<string, unknown> };
  const other = realSessionMark({ ...held.session, key: 'a'.repeat(20) } as never)!;
  expect(other).not.toBeNull();
  commit(s.repo, `an earlier landing\n\n${other}`, D2);
  expect(await s.landedAgain(s.land())).toEqual({ lines: [`refused ${s.id} session`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test.each<[string, boolean]>([
  ['first', true],
  ['second', false],
])('one id on two marks is refused when one of them fails, the failing one %s', async (_name, first) => {
  const s = await world({ again: {}, verdict: (input) => (input['answer'].text === 'Other' ? 'text' : null) });
  const bad = answerMark({ ...s.answer, text: 'Other' });
  const sha = s.land(first ? [s.marks[0]!, bad, s.marks[1]!] : [...s.marks, bad]);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [`refused ${s.id} text`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test.each<[string, Says]>([
  [
    'entryAt',
    {
      again: {},
      entry: () => {
        throw new Error('made-up failure');
      },
    },
  ],
  [
    'restsOn',
    {
      again: {
        restsOn: () => {
          throw new Error('made-up failure');
        },
      },
    },
  ],
])('a throw from %s in landing again is thrown on, with no receipt', async (_name, says) => {
  const s = await world(says);
  const sha = s.land(s.marks);
  await expect(s.landedAgain(sha, [s.id])).rejects.toThrow('made-up failure');
  expect(s.receipts()).toEqual([]);
});

test('"refuse" sends the refusal of an answer whose words cannot be read, when it is asked for', async () => {
  const s = await world({ words: () => 'unread' });
  await s.run();
  expect(await s.command.run({ repo: s.repo, spool: s.spool, now: NOW, nowGiven: false, hostname: HOST, refuse: s.id })).toEqual({ lines: [`not-recorded ${s.id} barred`], code: 0 });
  expect(s.receipts()).toEqual([pickedUp(s.id), notRecorded(s.id, 'barred')]);
});

// ---- only true records, lines that git would change, and an id already refused ----

test.each<[string, unknown]>([
  ['a promise of true', Promise.resolve(true)],
  ['the number 1', 1],
])('recorded that gives %s does not count the landing as signed', async (_name, given) => {
  const s = await world({ again: { recorded: () => given as boolean } });
  const sha = s.land(s.marks);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [`refused ${s.id} not as signed`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test.each<[string, string]>([
  ['a space', ' '],
  ['a tab', '\t'],
])('a line above that ends in %s stops the run before anything is written', async (_name, end) => {
  const s = await world({ before: ['Said: yes', `And: more${end}`] });
  const before = snapshot(s.spool);
  expect(await s.run()).toEqual({ lines: ['refused the landing lines'], code: 1 });
  expect(snapshot(s.spool)).toEqual(before);
});

test('white space within a line above, or before it, stays', async () => {
  const above = ['Said: yes and\tmore', '  set in'];
  const s = await world({ before: above });
  expect(await s.run()).toEqual({ lines: [`pass ${s.id} kettle.q1`, '  Answer: By tap, "Yes"', 'lines:', ...above, ...s.marks], code: 0 });
});

const RECORD = 'answers-refused.json';
const recordText = (spool: string): string => readFileSync(join(spool, RECORD), 'utf8');

test('a landing of an answer that a run refused is refused with the recorded reason', async () => {
  let refuse = true;
  const s = await world({ again: {}, verdict: () => (refuse ? 'kind' : null) });
  await s.run();
  refuse = false;
  const record = recordText(s.spool);
  const sent = s.receipts();
  const sha = s.land(s.marks);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [`refused ${s.id} kind`], code: 1 });
  expect(s.receipts()).toEqual(sent);
  expect(recordText(s.spool)).toBe(record);
});

test('a landing of an answer refused by "refuse" stays refused, also when its words can be read now', async () => {
  let readable = false;
  const s = await world({ again: {}, words: () => (readable ? { answer: 'read', before: [] } : 'unread') });
  await s.run();
  await s.command.run({ repo: s.repo, spool: s.spool, now: NOW, nowGiven: false, hostname: HOST, refuse: s.id });
  readable = true;
  const record = recordText(s.spool);
  const sent = s.receipts();
  const sha = s.land(s.marks);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: [`refused ${s.id} barred`], code: 1 });
  expect(s.receipts()).toEqual(sent);
  expect(recordText(s.spool)).toBe(record);
});

test('the record is asked before another mark for the item, and only for an id the message carries', async () => {
  const s = await world({ again: {} });
  const other = second(s, { item: ITEM });
  const absent = ulid('9');
  writeFileSync(join(s.spool, RECORD), JSON.stringify({ [s.id]: 'kind', [absent]: 'kind' }));
  const sha = s.land([...s.marks, answerMark(other)]);
  expect(await s.landedAgain(sha, [s.id, other.id, absent])).toEqual({ lines: [`refused ${s.id} kind`, `refused ${other.id} answered`, `refused ${absent}`], code: 1 });
  expect(s.receipts()).toEqual([]);
});

test('another answer in the same landing as a refused one is still accepted', async () => {
  const s = await world({ again: {} });
  const other = second(s);
  writeFileSync(join(s.spool, RECORD), JSON.stringify({ [s.id]: 'kind' }));
  const record = recordText(s.spool);
  const sha = s.land([...s.marks, answerMark(other)]);
  expect(await s.landedAgain(sha, [s.id, other.id])).toEqual({ lines: [`refused ${s.id} kind`], code: 1 });
  expect(s.receipts()).toEqual([landedReceipt(other.id, sha)]);
  expect(recordText(s.spool)).toBe(record);
});

test('a record of refusals that cannot be read stops landing again before any receipt', async () => {
  const s = await world({ again: {} });
  const sha = s.land(s.marks);
  writeFileSync(join(s.spool, RECORD), 'not json');
  const before = snapshot(s.spool);
  expect(await s.landedAgain(sha, [s.id])).toEqual({ lines: ['refused answers-refused.json'], code: 1 });
  expect(snapshot(s.spool)).toEqual(before);
});

// ---- a refusal outlives its landing ----

const recordOf = (spool: string): string | null => (existsSync(join(spool, RECORD)) ? recordText(spool) : null);
const recorded = (spool: string): unknown => JSON.parse(recordOf(spool) ?? '{}');
const onMainLine = (id: string, sha: string, reason: string): string =>
  `not confirmed ${id} ${sha}: main holds it, and the phone may show it as not recorded (${reason})`;

type Refused = {
  id: string;
  spool: string;
  run: () => Promise<{ lines: string[]; code: number }>;
  landedAgain: () => Promise<{ lines: string[]; code: number }>;
  receipts: () => unknown[];
};

// After a refusal whose answer has landed all the same, and whose cause is gone: `landed`, a run, one more run, and
// `landed` again. Both askings refuse in the same words, no receipt goes out and the record keeps its bytes.
async function staysRefused(s: Refused, reason: string, line: string, held: Record<string, string>): Promise<void> {
  const record = recordOf(s.spool);
  const sent = s.receipts();
  expect(recorded(s.spool)).toEqual(held);
  const seen = [await s.landedAgain(), await s.run(), await s.run(), await s.landedAgain()];
  const refused = { lines: [`refused ${s.id} ${reason}`], code: 1 };
  expect({ seen, record: recordOf(s.spool), sent: s.receipts() }).toEqual({ seen: [refused, { lines: [line], code: 0 }, { lines: [], code: 0 }, refused], record, sent });
}

type Real = Awaited<ReturnType<typeof real>>;
const realRefused = (s: Real, sha: string): Refused => ({ id: s.id, spool: s.spool, run: s.run, landedAgain: () => s.landedAgain(sha), receipts: s.receipts });
const realRefuses = async (s: Real, reason: string): Promise<void> => {
  expect(await s.run()).toEqual({ lines: [`not-recorded ${s.id} ${reason}`], code: 0 });
};

test('a refusal outlives its landing: a wrong signature', async () => {
  const s = await real();
  const file = join(s.spool, 'answers.json');
  const body = JSON.parse(readFileSync(file, 'utf8')) as { answers: { signature: string }[]; sessions: unknown[] };
  const answer = body.answers[0]!;
  answer.signature = `${answer.signature.startsWith('A') ? 'B' : 'A'}${answer.signature.slice(1)}`;
  writeFileSync(file, JSON.stringify(body));
  await realRefuses(s, 'answer-signature');
  const mark = realAnswerMark(answer, ITEM)!;
  const sha = s.land([s.marks[0]!, mark]);
  await staysRefused(realRefused(s, sha), 'answer-signature', onMainLine(s.id, sha, 'answer-signature'), { [s.id]: 'answer-signature' });
});

test('a key whose last day has passed is never recorded, and refuses both askings by being read again', async () => {
  const s = await real();
  const [key] = s.of.keys(s.repo, '') as { until: string | null }[];
  s.of.keys = () => [{ ...key!, until: '2026-12-04' }];
  await realRefuses(s, 'retired-key');
  const sha = s.land();
  await staysRefused(realRefused(s, sha), 'retired-key', `not confirmed ${s.id} ${sha}`, {});
});

test('a refusal outlives its landing: a question changed, and changed back before the landing', async () => {
  const s = await real();
  commitEntry(s.repo, reworded);
  await realRefuses(s, 'changed');
  commitEntry(s.repo, ENTRY);
  const sha = s.land();
  await staysRefused(realRefused(s, sha), 'changed', onMainLine(s.id, sha, 'changed'), { [s.id]: 'changed' });
});

test('a refusal outlives its landing: a question that no longer waits, refused by "refuse", and waits again', async () => {
  const s = await real();
  git(s.repo, ['rm', '-q', 'question.json']);
  commit(s.repo, 'no question', D2);
  await realRefuses(s, 'not-waiting');
  expect(recordOf(s.spool)).toBeNull();
  const refuse = answersFor(s.of).run({ repo: s.repo, spool: s.spool, now: NOW, nowGiven: false, hostname: HOST, refuse: s.id });
  expect(await refuse).toEqual({ lines: [`not-recorded ${s.id} not-waiting`], code: 0 });
  commitEntry(s.repo, ENTRY);
  const sha = s.land();
  await staysRefused(realRefused(s, sha), 'not-waiting', onMainLine(s.id, sha, 'not-waiting'), { [s.id]: 'not-waiting' });
});

test('a refusal outlives its landing: a question that asked to be confirmed, and asks for a tap again', async () => {
  const s = await real();
  commitEntry(s.repo, { item: ITEM, fields: FIELDS.map((f) => (f.name === 'by' ? { ...f, text: 'confirm' } : f)) });
  await realRefuses(s, 'kind');
  commitEntry(s.repo, ENTRY);
  const sha = s.land();
  await staysRefused(realRefused(s, sha), 'kind', onMainLine(s.id, sha, 'kind'), { [s.id]: 'kind' });
});

// The stand-in case: what made a run refuse is gone before the answer lands.
async function standInStays(says: Says, gone: () => void, reason: string): Promise<void> {
  const s = await world({ again: {}, ...says });
  expect(await s.run()).toEqual({ lines: [`not-recorded ${s.id} ${reason}`], code: 0 });
  gone();
  const sha = s.land(s.marks);
  const asked: Refused = { id: s.id, spool: s.spool, run: () => s.run(), landedAgain: () => s.landedAgain(sha, [s.id]), receipts: s.receipts };
  await staysRefused(asked, reason, onMainLine(s.id, sha, reason), { [s.id]: reason });
}

test('a refusal outlives its landing: words that do not fit, and fit later', async () => {
  let fit = false;
  await standInStays({ words: () => (fit ? { answer: 'read', before: [] } : null) }, () => (fit = true), 'barred');
});

test('a refusal outlives its landing: "session"', async () => {
  let refuse = true;
  await standInStays({ verdict: () => (refuse ? 'session' : null) }, () => (refuse = false), 'session');
});

test('real rules: a run refuses "too-old", the answer lands, and the record goes, with a line that says so', async () => {
  const s = await real();
  const late = () => answersFor(s.of).run({ repo: s.repo, spool: s.spool, now: new Date('2026-12-20T02:00:00Z'), nowGiven: false, hostname: HOST });
  expect(await late()).toEqual({ lines: [`not-recorded ${s.id} too-old`], code: 0 });
  expect(recorded(s.spool)).toEqual({ [s.id]: 'too-old' });
  const sent = s.receipts();
  const sha = s.land();
  const seen = [await late(), await late()];
  expect({ seen, record: recorded(s.spool), sent: s.receipts() }).toEqual({ seen: [{ lines: [onMainLine(s.id, sha, 'too-old')], code: 0 }, { lines: [], code: 0 }], record: {}, sent });
});

test('real rules: a run refuses "answered", the answer lands, and the record stays, with a line that says so', async () => {
  const s = await real();
  commit(s.repo, `notes\n\nanswer-note: ${s.id}`, D2);
  await realRefuses(s, 'answered');
  expect(recorded(s.spool)).toEqual({ [s.id]: 'answered' });
  const sent = s.receipts();
  const sha = s.land();
  const seen = [await s.run(), await s.run()];
  expect({ seen, record: recorded(s.spool), sent: s.receipts() }).toEqual({ seen: [{ lines: [onMainLine(s.id, sha, 'answered')], code: 0 }, { lines: [], code: 0 }], record: { [s.id]: 'answered' }, sent });
});

// What a run stopped between its record and its receipts leaves: the record, and the marker that lists what it owes. The
// marker also lists an id that is not on main, which is still sent.
test.each<[string, boolean]>([
  ['kind', true],
  ['too-old', false],
  ['answered', true],
])('a refusal "%s" still owed when the answer is found on main: nothing is sent for it, and the record stays: %s', async (reason, stays) => {
  const s = await world({ again: {} });
  await s.run();
  const sent = s.receipts();
  const owed = ulid('9');
  const marker = join(s.spool, 'answers-refusing.json');
  writeFileSync(join(s.spool, RECORD), JSON.stringify({ [s.id]: reason, [owed]: 'kind' }));
  writeFileSync(marker, JSON.stringify({ refusing: { [s.id]: reason, [owed]: 'kind' } }));
  const sha = s.land(s.marks);
  const seen = [await s.run(), await s.run()];
  expect({ seen, marker: existsSync(marker), record: recorded(s.spool), sent: s.receipts() }).toEqual({
    seen: [{ lines: [onMainLine(s.id, sha, reason)], code: 0 }, { lines: [], code: 0 }],
    marker: false,
    record: stays ? { [s.id]: reason, [owed]: 'kind' } : { [owed]: 'kind' },
    sent: [...sent, notRecorded(owed, 'kind')],
  });
});

test('two answers to one item: the one refused by hand lands instead of the one that passed, and stays refused', async () => {
  const s = await world({ again: {} });
  const other = second(s, { item: ITEM });
  serve(s, [s.answer, other]);
  expect((await s.run()).lines).toContain(`not-recorded ${other.id} answered`);
  expect(recordOf(s.spool)).toBeNull();
  const refuse = s.command.run({ repo: s.repo, spool: s.spool, now: NOW, nowGiven: false, hostname: HOST, refuse: other.id });
  expect(await refuse).toEqual({ lines: [`not-recorded ${other.id} answered`], code: 0 });
  const sent = s.receipts();
  const sha = s.land([s.marks[0]!, answerMark(other)]);
  const first = await s.landedAgain(sha, [other.id]);
  // The run also refuses the answer that passed: another one stands on main for its item.
  const runs = [await s.run(), await s.run()];
  const record = recordOf(s.spool);
  const last = await s.landedAgain(sha, [other.id]);
  const refused = { lines: [`refused ${other.id} answered`], code: 1 };
  const passedOne = `not-recorded ${s.id} answered`;
  expect({ first, runs, last, record: recorded(s.spool), sent: s.receipts() }).toEqual({
    first: refused,
    runs: [{ lines: [onMainLine(other.id, sha, 'answered'), passedOne], code: 0 }, { lines: [passedOne], code: 0 }],
    last: refused,
    record: { [other.id]: 'answered', [s.id]: 'answered' },
    sent: [...sent, notRecorded(s.id, 'answered')],
  });
  expect(recordOf(s.spool)).toBe(record);
});

test('only a refusal that was really made is kept: "answered" in one run alone leaves the other answer free to land', async () => {
  let unread = false;
  const s = await world({ again: {}, words: (a) => (unread && a.id === ulid('1') ? 'unread' : { answer: 'read', before: [] }) });
  const other = second(s, { item: ITEM });
  serve(s, [s.answer, other]);
  expect((await s.run()).lines).toContain(`not-recorded ${other.id} answered`);
  expect(recordOf(s.spool)).toBeNull();
  expect(s.receipts()).toEqual([pickedUp(s.id), pickedUp(other.id)]);
  unread = true;
  const refuse = s.command.run({ repo: s.repo, spool: s.spool, now: NOW, nowGiven: false, hostname: HOST, refuse: s.id });
  expect(await refuse).toEqual({ lines: [`not-recorded ${s.id} barred`], code: 0 });
  expect((await s.run()).lines).toContain(`pass ${other.id} ${ITEM}`);
  const sha = s.land([s.marks[0]!, answerMark(other)]);
  expect(await s.landedAgain(sha, [other.id])).toEqual({ lines: [], code: 0 });
  expect(recorded(s.spool)).toEqual({ [s.id]: 'barred' });
  expect(s.receipts()).toEqual([pickedUp(s.id), pickedUp(other.id), notRecorded(s.id, 'barred'), landedReceipt(other.id, sha)]);
});

test('a run stopped before its receipts, then a run by hand that takes the marker away: the next line still says "may show"', async () => {
  const s = await world({ again: {}, words: (a) => (a.id === ulid('5') ? 'unread' : { answer: 'read', before: [] }) });
  const other = second(s);
  serve(s, [s.answer, other]);
  await s.run();
  const sent = s.receipts();
  const marker = join(s.spool, 'answers-refusing.json');
  writeFileSync(join(s.spool, RECORD), JSON.stringify({ [s.id]: 'kind' }));
  writeFileSync(marker, JSON.stringify({ refusing: { [s.id]: 'kind' } }));
  const sha = s.land(s.marks);
  const refuse = s.command.run({ repo: s.repo, spool: s.spool, now: NOW, nowGiven: false, hostname: HOST, refuse: other.id });
  const line = onMainLine(s.id, sha, 'kind');
  const unreadLine = `not-recorded ${other.id} barred`;
  expect(await refuse).toEqual({ lines: [line, unreadLine], code: 0 });
  expect(existsSync(marker)).toBe(false);
  // The picked file was not written: the run by hand ends before that.
  expect(readFileSync(join(s.spool, 'answers-picked.json'), 'utf8')).toContain(s.id);
  const runs = [await s.run(), await s.run()];
  expect({ runs, record: recorded(s.spool), sent: s.receipts() }).toEqual({
    runs: [{ lines: [line, unreadLine], code: 0 }, { lines: [unreadLine], code: 0 }],
    record: { [s.id]: 'kind', [other.id]: 'barred' },
    sent: [...sent, notRecorded(other.id, 'barred')],
  });
});

test('for a case that does not check again, a run that finds a refused answer on main drops its record, as today', async () => {
  let refuse = true;
  const s = await world({ verdict: () => (refuse ? 'kind' : null) });
  await s.run();
  refuse = false;
  expect(recorded(s.spool)).toEqual({ [s.id]: 'kind' });
  const sent = s.receipts();
  s.land(s.marks);
  expect(await s.run()).toEqual({ lines: [], code: 0 });
  expect(recordOf(s.spool)).toBe('{}\n');
  expect(s.receipts()).toEqual(sent);
});

test('for a case that does not check again, an "answered" record goes too when its answer is found on main', async () => {
  let refuse = true;
  // The id is used on main, so the refusal is final and is kept.
  const s = await world({ history: `notes\n\nanswer-note: ${ulid('1')}`, verdict: () => (refuse ? 'answered' : null) });
  await s.run();
  refuse = false;
  expect(recorded(s.spool)).toEqual({ [s.id]: 'answered' });
  const sent = s.receipts();
  s.land(s.marks);
  expect(await s.run()).toEqual({ lines: [], code: 0 });
  expect(recordOf(s.spool)).toBe('{}\n');
  expect(s.receipts()).toEqual(sent);
});

// ---- whether there are keys for this repository ----

// The command is given the repository by a relative path; the case gets the resolved one, the same for every function.
async function askedAbout(says: Says, args: (s: World) => string[]) {
  const given: unknown[] = [];
  const s = await world({
    ...says,
    ready: async (input) => {
      given.push(input);
      return null;
    },
  });
  const typed = args(s);
  const command = commandFor(() => s.stall, { repo: relative(process.cwd(), s.repo), host: () => HOST });
  const code = await command(typed, { spool: s.spool, out: () => {}, err: () => {} });
  return { s, given, code };
}

test('a run asks about the keys of its repository, resolved', async () => {
  const { s, given, code } = await askedAbout({}, () => ['--now', '2026-12-03T02:00:00Z']);
  expect(code).toBe(0);
  expect(s.keyCalls.map(([repo]) => repo)).toEqual([s.repo]);
  expect(given).toEqual([{ repo: s.repo }]);
});

test('landing again asks about the keys of its repository, resolved', async () => {
  let sha = '';
  const { s, given, code } = await askedAbout({ again: {} }, (w) => {
    sha = w.land(w.marks);
    return ['landed', sha, w.id];
  });
  expect(code).toBe(0);
  expect(s.keyCalls.map(([repo]) => repo)).toEqual([s.repo]);
  expect(given).toEqual([{ repo: s.repo }]);
});

// ---- an answer made from a list that was too old ----

// The list was built on the 3rd of the case's zone, and main's next commit is of that day too. The answer is of the 7th:
// more than two days later.
const THEN = new Date('2026-12-07T02:00:00Z');

async function late() {
  const { repo, spool, of: base, receipts } = await real();
  const passkey = await madeUpKey();
  const command = answersFor({ ...base, keys: () => [{ spki: base64urlEncode(passkey.spki), from: '2026-01-01', until: null }] });
  const sign = async (builtFrom: string) => {
    const signed = await madeUpAnswers({ project: 'tea-stall', item: ITEM, fields: FIELDS, hostname: HOST, builtFrom, passkey, day: '2026-12-07', from: '2026-12-07T01:00:00Z' });
    return { answer: signed.answers[0]!, session: signed.sessions[0]!, id: signed.answers[0]!.id };
  };
  type Signed = Awaited<ReturnType<typeof sign>>;
  const holds = (...all: Signed[]): void => {
    rmSync(join(spool, 'answers-picked.json'), { force: true });
    writeFileSync(join(spool, 'answers.json'), JSON.stringify({ answers: all.map((s) => s.answer), sessions: all.map((s) => s.session) }));
  };
  const old = await sign(git(repo, ['rev-parse', 'HEAD']));
  holds(old);
  return {
    repo, sign, holds, receipts, id: old.id, old,
    next: () => commit(repo, 'next', D2),
    land: (s: Signed) => commit(repo, `landed\n\n${realSessionMark(s.session as never)!}\n${realAnswerMark(s.answer, ITEM)!}`, D2),
    run: async (now = THEN) => (await command.run({ repo, spool, now, nowGiven: false, hostname: HOST })).lines,
    refusals: () => receipts().filter((r) => r.state === 'not-recorded'),
  };
}

test('a late answer: told once that it is behind, however often it runs, when main has a commit after the list\'s', async () => {
  const s = await late();
  s.next();
  for (let i = 0; i < 3; i += 1) expect(await s.run()).toEqual([`not-recorded ${s.id} behind`]);
  expect(s.refusals()).toEqual([notRecorded(s.id, 'behind')]);
});

test('a late answer: with no commit after the list\'s nothing is sent, and it passes when its day has come', async () => {
  const s = await late();
  expect(await s.run(NOW)).toEqual([`not-recorded ${s.id} behind`]);
  expect(s.refusals()).toEqual([]);
  expect((await s.run())[0]).toBe(`pass ${s.id} ${ITEM}`);
  expect(s.refusals()).toEqual([]);
});

test('a late answer: held back while another answer to the question passes, whichever comes first', async () => {
  const s = await late();
  const newer = await s.sign(s.next());
  for (const order of [[s.old, newer], [newer, s.old]]) {
    s.holds(...order);
    const lines = await s.run();
    expect(lines).toContain(`not-recorded ${s.id} behind`);
    expect(lines).toContain(`pass ${newer.id} ${ITEM}`);
    expect(s.refusals()).toEqual([]);
  }
});

test('a late answer: "answered", not "behind", when another answer to the question stands on main', async () => {
  const s = await late();
  const newer = await s.sign(s.next());
  s.holds(s.old, newer);
  await s.run();
  s.land(newer);
  for (let i = 0; i < 2; i += 1) expect(await s.run()).toContain(`not-recorded ${s.id} answered`);
  expect(s.refusals()).toEqual([notRecorded(s.id, 'answered')]);
});

test('a late answer: another late one to the same question holds nothing back, and each is told once', async () => {
  const s = await late();
  const other = await s.sign(s.old.answer.builtFrom);
  s.next();
  s.holds(s.old, other);
  for (let i = 0; i < 2; i += 1) await s.run();
  expect(s.refusals()).toEqual([notRecorded(s.id, 'behind'), notRecorded(other.id, 'behind')]);
});

test('a late answer: "not-waiting" when the question is gone from main, and nobody is asked to answer again', async () => {
  const s = await late();
  git(s.repo, ['rm', '-q', 'question.json']);
  s.next();
  expect(await s.run()).toEqual([`not-recorded ${s.id} not-waiting`]);
  expect(s.refusals().filter((r) => (r as { reason?: string }).reason === 'behind')).toEqual([]);
});
