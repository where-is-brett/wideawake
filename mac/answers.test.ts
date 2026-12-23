// The one answers command, run for a made-up case, a tea stall. Its rules are stand-ins that need no signature, so what
// each row shows is that a particular comes from the case. The real rules are held by an adapter's own tests.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answersFor, commandFor } from './answers.ts';
import type { AnswersCase } from './answers.ts';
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
  const stall: AnswersCase = {
    project: 'tea-stall',
    zone: ZONE,
    prefix: 'answer-',
    label: 'lines:',
    rules: {
      spoolAnswerOk: answerOk,
      spoolSessionOk: sessionOk,
      sessionMark,
      answerMark,
      parseMark,
      landingMarks: (passes: { answer: Answer; session: Session }[]) => [...new Set(passes.map((p) => sessionMark(p.session))), ...passes.map((p) => answerMark(p.answer))],
      certificateReason: async (_session: unknown, ctx: unknown, _crypto: unknown, zone: string) => {
        certificates.push({ input: ctx as Record<string, any>, zone });
        return null;
      },
      checkAnswer: async (input: unknown, _crypto: unknown, zone: string) => {
        checks.push({ input: input as Record<string, any>, zone });
        return says.refused === undefined ? { ok: true as const } : { ok: false as const, reason: says.refused };
      },
    },
    keys: () => [{ made: 'up' }],
    entryAt: (_repo: string, sha: string, item: string) => {
      entries.push([sha, item]);
      return { sha, item };
    },
    entryValid: () => says.valid ?? true,
    refOf: (item: string) => (says.ref === undefined ? item : says.ref(item)),
    wordsFor: (_repo: string, _main: string, a) => (says.barred ? null : { answer: `By tap, "${(a as Answer).text}"`, before: says.before ?? [] }),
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
    marks: [sessionMark(session), answerMark(answer)],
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
