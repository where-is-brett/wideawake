// The answers command, stopped part of the way: at each write, each removal, each sync and at a git call. No answer and
// no receipt may be lost, and no refusal may go out for an answer that has landed. The project is made up, a tea stall:
// its question and its keys are two files of its repository. The rules and the signatures are the real ones.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerLine, answerMark, certificateReason, checkAnswer, landingMarks, parseMark, sessionMark, spoolAnswerOk, spoolSessionOk } from '../format/answer-rules.js';
import { base64urlEncode } from '../format/contract.js';
import type { Field } from '../format/display.ts';
import { madeUpKey } from '../format/test-p256.ts';
import { madeUpAnswers } from '../package/made-up-answers.ts';
import type { MadeUpAnswer, MadeUpSession } from '../package/made-up-answers.ts';
import { answersFor, commandFor, fileAt } from './answers.ts';
import type { AnswersCase } from './answers.ts';
import type { ReceiptIn } from './answers.ts';

// ---- the faults ----

// Every write, removal and sync of a run is recorded under the name of what it touches, and still runs for real.
// crashAt: that step throws before it is done. crashAfter: it throws once it is done. failSync: the n-th sync fails.
const hook = vi.hoisted(() => ({
  crashAt: null as string | null,
  crashAfter: null as string | null,
  failSync: null as number | null,
  syncs: 0,
  events: [] as string[],
  failGit: null as string[] | null,
  failAs: {} as Record<string, unknown>,
  fakeOut: null as string | null,
}));
const names = vi.hoisted(() => ({
  'answers-refusing.json': 'the refusing marker',
  'answers-refused.json': 'the refused record',
  'answers-owed.json': 'the owed marker',
  'answers-picked.json': 'the picked file',
}) as Record<string, string>);
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  return {
    ...real,
    unlinkSync: (path: string) => {
      const name = names[String(path).split('/').at(-1)!];
      if (name !== undefined) {
        const step = `the removal of ${name}`;
        hook.events.push(step);
        if (hook.crashAt === step) throw new Error('injected crash');
      }
      return real.unlinkSync(path);
    },
  };
});
vi.mock('./spool.ts', async (original) => {
  const real = await original<typeof import('./spool.ts')>();
  return {
    ...real,
    writeAtomic: (path: string, text: string, mode?: number) => {
      const file = path.split('/').at(-1)!;
      const kind = text.includes('"not-recorded"') ? 'refusal' : text.includes('"landed"') ? 'landed' : 'picked-up';
      const step = file.endsWith('-outcome.json') ? `the ${kind} receipts` : (names[file] ?? file);
      hook.events.push(step);
      if (hook.crashAt === step) throw new Error('injected crash');
      real.writeAtomic(path, text, mode);
      if (hook.crashAfter === step) throw new Error('injected crash');
    },
    syncDir: (dir: string) => {
      const step = `a sync of the ${dir.endsWith('/outbox') ? 'outbox' : 'spool'}`;
      if (++hook.syncs === hook.failSync) {
        hook.events.push(`failed: ${step}`);
        throw new Error('injected sync failure');
      }
      hook.events.push(step);
      return real.syncDir(dir);
    },
  };
});
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  return {
    ...real,
    // One git call whose arguments carry every word of hook.failGit fails once, or prints hook.fakeOut.
    execFileSync: (file: string, args: string[], options: unknown) => {
      if (hook.failGit !== null && hook.failGit.every((w) => args.some((a) => a.includes(w)))) {
        hook.failGit = null;
        if (hook.fakeOut !== null) return hook.fakeOut;
        throw Object.assign(new Error('injected git failure'), hook.failAs);
      }
      return (real.execFileSync as (...a: unknown[]) => unknown)(file, args, options);
    },
  };
});

function arm(): void {
  hook.events.length = 0;
  hook.syncs = 0;
}
function disarm(): void {
  hook.crashAt = null;
  hook.crashAfter = null;
  hook.failSync = null;
  hook.failGit = null;
  hook.failAs = { code: 'EAGAIN' };
  hook.fakeOut = null;
}
// Runs `go` and stops it at one step: it must throw, and that step must be the last thing it did.
async function crash(at: string, go: () => Promise<unknown>, when: 'crashAt' | 'crashAfter' = 'crashAt'): Promise<void> {
  arm();
  hook[when] = at;
  await expect(go()).rejects.toThrow('injected crash');
  expect(hook.events.at(-1)).toBe(at);
  disarm();
}
// Runs `go` with its n-th sync failing: the fixed line, code 1, and nothing after that sync.
async function unsynced(n: number, go: () => Promise<{ lines: string[]; code: number }>): Promise<void> {
  arm();
  hook.failSync = n;
  const r = await go();
  expect(r.code).toBe(1);
  expect(r.lines.at(-1)).toBe('could not make the writes durable');
  expect(hook.events.at(-1)).toMatch(/^failed: a sync of the /);
  disarm();
}

// ---- a made-up project, a repository and a spool ----

const ZONE = 'Europe/London';
const HOST = 'stall.example';
const PROJECT = 'tea-stall';
const ITEM = 'kettle.q1';
const NOW = new Date('2026-12-03T02:00:00Z');
const LATE = new Date('2026-12-11T02:00:00Z'); // past the seventh day after the answer
const BUILT_AT = '2026-12-03T01:00:00Z';
const AFTER = '2026-12-03T01:30:00Z';
const PLANTED = `${'0'.repeat(25)}1`;
const AWAY = `${'0'.repeat(25)}2`;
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
const QUESTION = 'question.json';
const KEYS = 'keys.json';

const made: string[] = [];
beforeEach(disarm);
afterEach(() => {
  disarm();
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (label: string): string => {
  const d = mkdtempSync(join(tmpdir(), `wideawake-answers-crash-${label}-`));
  made.push(d);
  return d;
};

function git(repo: string, args: string[], date = BUILT_AT): string {
  const env = { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date };
  const r = spawnSync('/usr/bin/git', ['-C', repo, ...args], { env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
// A file given as null is removed by the commit.
function commit(repo: string, message: string, files: Record<string, string | null> = {}, date = AFTER): string {
  for (const [path, text] of Object.entries(files)) {
    if (text === null) git(repo, ['rm', '-q', path]);
    else {
      writeFileSync(join(repo, path), text);
      git(repo, ['add', path]);
    }
  }
  git(repo, ['commit', '-q', '--allow-empty', '-m', message], date);
  return git(repo, ['rev-parse', 'HEAD']);
}

type Signed = { answer: MadeUpAnswer; session: MadeUpSession };

// One repository whose commit `built` holds the question and the keys, and three answers to that question: `good`, a
// genuine one; `planted`, the good one with its text changed, which fails its signature for good; `later`, a second
// genuine one with a session of its own. The spool is served `good` alone until a row says otherwise.
async function world(says: { again?: boolean } = {}) {
  const passkey = await madeUpKey();
  const keys = JSON.stringify([{ spki: base64urlEncode(passkey.spki), from: '2026-01-01', until: null }]);
  const repo = temp('repo');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.name', 't']);
  git(repo, ['config', 'user.email', 't@example.invalid']);
  commit(repo, 'root', {}, BUILT_AT);
  const built = commit(repo, 'built', { [QUESTION]: JSON.stringify({ item: ITEM, fields: FIELDS }), [KEYS]: keys }, BUILT_AT);
  const sign = async (): Promise<Signed> => {
    const signed = await madeUpAnswers({ project: PROJECT, item: ITEM, fields: FIELDS, hostname: HOST, builtFrom: built, passkey });
    return { answer: signed.answers[0]!, session: signed.sessions[0]! };
  };
  const good = await sign();
  const later = await sign();
  const planted: Signed = { answer: { ...good.answer, id: PLANTED, text: 'No' }, session: good.session };

  const spool = temp('spool');
  const serve = (...given: Signed[]) =>
    writeFileSync(join(spool, 'answers.json'), JSON.stringify({ answers: given.map((g) => g.answer), sessions: [...new Set(given.map((g) => g.session))] }));
  serve(good);

  const of: AnswersCase = {
    project: PROJECT,
    zone: ZONE,
    prefix: 'answer-',
    label: 'lines:',
    rules: { spoolAnswerOk, spoolSessionOk, sessionMark, answerMark, parseMark, landingMarks, certificateReason, checkAnswer } as unknown as AnswersCase['rules'],
    keys: (inRepo, at) => {
      const text = fileAt(inRepo, at, KEYS);
      return text === null ? [] : (JSON.parse(text) as unknown[]);
    },
    entryAt: (inRepo, at, item) => {
      const text = fileAt(inRepo, at, item === ITEM ? QUESTION : `${item}.json`);
      return text === null ? null : (JSON.parse(text) as unknown);
    },
    entryValid: () => true,
    refOf: (item) => item,
    wordsFor: (_repo, _main, a) => ({ answer: answerLine(a)!, before: [] }),
    ...(says.again === true ? { again: {} } : {}),
  };
  const command = answersFor(of);
  const marks = (g: Signed): string[] => [sessionMark(g.session as never)!, answerMark(g.answer, g.answer.item)!];

  return {
    repo,
    spool,
    built,
    keys,
    of,
    command,
    good,
    later,
    planted,
    serve,
    marks,
    run: (now = NOW, nowGiven = false) => command.run({ repo, spool, now, nowGiven, hostname: HOST }),
    refuse: (now = NOW) => command.run({ repo, spool, now, nowGiven: false, hostname: HOST, refuse: good.answer.id }),
    removeKeys: () => commit(repo, 'no keys', { [KEYS]: null }),
    restoreKeys: () => commit(repo, 'keys', { [KEYS]: keys }),
    land: (g: Signed = good) => commit(repo, `landed\n\n${marks(g).join('\n')}`),
    // A second question, committed now, and a genuine answer to it.
    ask: async (item: string): Promise<Signed> => {
      const at = commit(repo, 'asked', { [`${item}.json`]: JSON.stringify({ item, fields: FIELDS }) });
      const signed = await madeUpAnswers({ project: PROJECT, item, fields: FIELDS, hostname: HOST, builtFrom: at, passkey });
      return { answer: signed.answers[0]!, session: signed.sessions[0]! };
    },
  };
}
type World = Awaited<ReturnType<typeof world>>;

// The receipts in the outbox; with `seen`, only those of files that were not there then.
const files = (spool: string): string[] => (existsSync(join(spool, 'outbox')) ? readdirSync(join(spool, 'outbox')).filter((f) => !f.startsWith('.')).sort() : []);
const receipts = (spool: string, seen: string[] = []): ReceiptIn[] =>
  files(spool)
    .filter((f) => !seen.includes(f))
    .flatMap((f) => (JSON.parse(readFileSync(join(spool, 'outbox', f), 'utf8')) as { receipts: ReceiptIn[] }).receipts);
const count = (list: ReceiptIn[], id: string, state: ReceiptIn['state']): number => list.filter((r) => r.id === id && r.state === state).length;
const refusals = (spool: string): ReceiptIn[] => receipts(spool).filter((r) => r.state === 'not-recorded');
const refusal = (id: string, reason: string): ReceiptIn => ({ id, state: 'not-recorded', commit: null, reason });
const pickedUp = (id: string): ReceiptIn => ({ id, state: 'picked-up', commit: null, reason: null });

const has = (spool: string, name: string): boolean => existsSync(join(spool, name));
const read = (spool: string, name: string): unknown => JSON.parse(readFileSync(join(spool, name), 'utf8'));
const picked = (spool: string): string[] => (has(spool, 'answers-picked.json') ? Object.keys((read(spool, 'answers-picked.json') as { answers: object }).answers).sort() : []);
const OWED = 'answers-owed.json';
const RECORD = 'answers-refused.json';
const MARKER = 'answers-refusing.json';
const LOCK = 'answers.lock';
const bothOf = (w: World): string[] => [w.planted.answer.id, w.good.answer.id].sort();
const passes = (g: Signed): string => `pass ${g.answer.id} ${ITEM}`;

// ---- a run with a refused and a genuine answer, stopped at each step of the pickup and at the refusal receipts ----

// Stops the first run at `at`, checks what holds at every such point, and runs again.
async function stoppedPickup(at: string) {
  const w = await world();
  w.serve(w.planted, w.good);
  await crash(at, () => w.run());
  // However far the run got, a picked-up receipt is never out before its answer is in the picked file.
  for (const r of receipts(w.spool).filter((x) => x.state === 'picked-up')) expect(picked(w.spool)).toContain(r.id);
  expect(has(w.spool, LOCK)).toBe(false);
  const markerLeft = has(w.spool, OWED);
  const seen = files(w.spool);
  expect((await w.run()).code).toBe(0);
  expect(has(w.spool, OWED)).toBe(false);
  expect(picked(w.spool)).toEqual(bothOf(w));
  const delta = receipts(w.spool, seen);
  return { w, markerLeft, delta, all: receipts(w.spool), planted: w.planted.answer.id, good: w.good.answer.id };
}

test('a crash at the refusal receipts: the next run sends every receipt once', async () => {
  const r = await stoppedPickup('the refusal receipts');
  expect(r.markerLeft).toBe(false);
  expect(count(r.delta, r.planted, 'not-recorded')).toBe(1);
  expect(count(r.delta, r.planted, 'picked-up')).toBe(1);
  expect(count(r.delta, r.good, 'picked-up')).toBe(1);
  expect(r.delta).toHaveLength(3);
});

test('a crash at the owed marker: the refusal is out already, and the next run sends the rest once', async () => {
  const r = await stoppedPickup('the owed marker');
  expect(r.markerLeft).toBe(false);
  expect(count(r.all, r.planted, 'not-recorded')).toBe(1);
  expect(count(r.delta, r.planted, 'not-recorded')).toBe(0);
  expect(count(r.delta, r.planted, 'picked-up')).toBe(1);
  expect(count(r.delta, r.good, 'picked-up')).toBe(1);
});

test('a crash at the picked file: the marker lists ids the picked file lacks and sends nothing for them, and they are picked again', async () => {
  const r = await stoppedPickup('the picked file');
  expect(r.markerLeft).toBe(true);
  expect(count(r.delta, r.planted, 'picked-up')).toBe(1);
  expect(count(r.delta, r.good, 'picked-up')).toBe(1);
  expect(count(r.all, r.planted, 'not-recorded')).toBe(1);
  expect(count(r.delta, r.planted, 'not-recorded')).toBe(0);
  expect(r.delta).toHaveLength(2);
});

test('a crash at the picked-up receipts: the next run sends them from the marker, once, and nothing else', async () => {
  const r = await stoppedPickup('the picked-up receipts');
  expect(r.markerLeft).toBe(true);
  expect(count(r.delta, r.planted, 'picked-up')).toBe(1);
  expect(count(r.delta, r.good, 'picked-up')).toBe(1);
  expect(r.delta).toHaveLength(2);
  expect(count(r.all, r.planted, 'not-recorded')).toBe(1);
});

test('a crash at the removal of the owed marker: a picked-up receipt may go twice, which the site takes as a no-op', async () => {
  const r = await stoppedPickup('the removal of the owed marker');
  expect(r.markerLeft).toBe(true);
  expect(count(r.delta, r.planted, 'picked-up')).toBe(1);
  expect(count(r.delta, r.good, 'picked-up')).toBe(1);
  expect(count(r.all, r.good, 'picked-up')).toBe(2);
});

test('a run that stops while it sends what an earlier run owed keeps the marker, and the next run sends it once', async () => {
  const w = await world();
  await crash('the picked-up receipts', () => w.run());
  expect(has(w.spool, OWED)).toBe(true);
  await crash('the picked-up receipts', () => w.run());
  expect(has(w.spool, OWED)).toBe(true);
  const seen = files(w.spool);
  await w.run();
  expect(has(w.spool, OWED)).toBe(false);
  expect(receipts(w.spool, seen)).toEqual([pickedUp(w.good.answer.id)]);
});

test('an outbox that is a link when receipts are owed gets nothing, and the marker is left', async () => {
  const w = await world();
  await crash('the picked-up receipts', () => w.run());
  rmSync(join(w.spool, 'outbox'), { recursive: true });
  const target = temp('target');
  symlinkSync(target, join(w.spool, 'outbox'));
  expect(await w.run()).toEqual({ lines: ['refused outbox'], code: 1 });
  expect(readdirSync(target)).toEqual([]);
  expect(has(w.spool, OWED)).toBe(true);
});

test('the owed marker lists the ids picked in this run, not those picked before', async () => {
  const w = await world();
  await w.run();
  w.serve(w.later);
  await crash('the picked-up receipts', () => w.run());
  expect(read(w.spool, OWED)).toEqual({ owed: [w.later.answer.id] });
});

// ---- a refusal owed for an answer picked earlier, stopped at each of its four steps ----

test.each<[string, boolean, number, number]>([
  ['the refusing marker', false, 0, 1],
  ['the refused record', true, 0, 1],
  ['the refusal receipts', true, 0, 1],
  // The receipt is out and the marker is still there, so it goes once more, which the store takes as a no-op.
  ['the removal of the refusing marker', true, 1, 2],
])('an automatic refusal, a crash at %s: the next run ends it', async (at, markerStays, atCrash, total) => {
  const w = await world();
  await w.run();
  await crash(at, () => w.run(LATE));
  expect(has(w.spool, LOCK)).toBe(false);
  expect(refusals(w.spool)).toHaveLength(atCrash);
  expect(has(w.spool, MARKER)).toBe(markerStays);
  expect((await w.run(LATE)).code).toBe(0);
  expect(has(w.spool, MARKER)).toBe(false);
  expect(read(w.spool, RECORD)).toEqual({ [w.good.answer.id]: 'too-old' });
  const third = files(w.spool);
  await w.run(LATE);
  expect(files(w.spool)).toEqual(third);
  expect(refusals(w.spool)).toHaveLength(total);
});

// ---- a refusal by hand, stopped at each of its four steps ----

// A picked answer whose key has left main: a failure that may change, so only `refuse` sends it.
async function stoppedRefuse(at: string) {
  const w = await world();
  await w.run();
  w.removeKeys();
  await crash(at, () => w.refuse());
  const atCrash = refusals(w.spool).length;
  expect((await w.run()).code).toBe(0);
  expect(has(w.spool, MARKER)).toBe(false);
  return { w, atCrash, total: refusals(w.spool).length };
}

test('refuse, a crash at the refusing marker: nothing is sent, and nothing is owed', async () => {
  const r = await stoppedRefuse('the refusing marker');
  expect(r.total).toBe(0);
});

test('refuse, a crash at the refused record: the next run drops the marker and sends nothing, and refuse run again sends one', async () => {
  const r = await stoppedRefuse('the refused record');
  expect(r.atCrash).toBe(0);
  expect(r.total).toBe(0);
  const id = r.w.good.answer.id;
  expect(await r.w.refuse()).toEqual({ lines: [`not-recorded ${id} retired-key`], code: 0 });
  expect(refusals(r.w.spool)).toHaveLength(1);
  expect(read(r.w.spool, RECORD)).toEqual({ [id]: 'retired-key' });
});

test('refuse, a crash at the refusal receipts: the next run sends it once', async () => {
  const r = await stoppedRefuse('the refusal receipts');
  expect(r.atCrash).toBe(0);
  expect(r.total).toBe(1);
});

test('refuse, a crash at the removal of the refusing marker: the receipt may go twice', async () => {
  const r = await stoppedRefuse('the removal of the refusing marker');
  expect(r.atCrash).toBe(1);
  expect(r.total).toBe(2);
});

// ---- a sync that fails ----

const SPOOL = 'a sync of the spool';
const OUTBOX = 'a sync of the outbox';
const REFUSED_STEPS = ['the refusing marker', SPOOL, 'the refused record', SPOOL];
const SENT_STEPS = ['the refusal receipts', OUTBOX, 'the removal of the refusing marker'];
const OWED_STEPS = ['the picked-up receipts', OUTBOX, 'the removal of the owed marker'];
const PICKUP_STEPS = ['the owed marker', SPOOL, 'the picked file', SPOOL];
type Scenario = { steps: string[]; make: (w: World) => Promise<Date> };
const marked = (w: World) => {
  writeFileSync(join(w.spool, RECORD), JSON.stringify({ [w.good.answer.id]: 'too-old' }));
  writeFileSync(join(w.spool, MARKER), JSON.stringify({ refusing: { [w.good.answer.id]: 'too-old' } }));
};
const SCENARIOS: Record<string, Scenario> = {
  'a first pickup': { steps: [...PICKUP_STEPS, SPOOL, ...OWED_STEPS], make: async () => NOW },
  'a refusal of an answer picked earlier': {
    steps: [...REFUSED_STEPS, ...SENT_STEPS],
    make: async (w) => {
      await w.run();
      return LATE;
    },
  },
  'a refused and a genuine answer together': {
    steps: [...REFUSED_STEPS, SPOOL, ...SENT_STEPS, ...PICKUP_STEPS, ...OWED_STEPS],
    make: async (w) => {
      w.serve(w.planted, w.good);
      return NOW;
    },
  },
  'receipts owed at the start': {
    steps: OWED_STEPS,
    make: async (w) => {
      await w.run();
      writeFileSync(join(w.spool, OWED), JSON.stringify({ owed: [w.good.answer.id] }));
      return NOW;
    },
  },
  'a refusal owed at the start': {
    steps: ['the refused record', SPOOL, ...SENT_STEPS],
    make: async (w) => {
      await w.run();
      marked(w);
      return NOW;
    },
  },
};
const SYNCS = Object.entries(SCENARIOS).flatMap(([name, s]) =>
  s.steps.flatMap((step, i) => (step === SPOOL || step === OUTBOX ? [{ name, cut: i, n: s.steps.slice(0, i + 1).filter((x) => x === SPOOL || x === OUTBOX).length, after: s.steps[i - 1]! }] : [])),
);

test.each(SYNCS)('$name: sync $n, after $after, fails: the fixed line, and no later step runs', async ({ name, cut, n }) => {
  const s = SCENARIOS[name]!;
  const w = await world();
  const now = await s.make(w);
  await unsynced(n, () => w.run(now));
  expect(hook.events).toEqual([...s.steps.slice(0, cut), `failed: ${s.steps[cut]}`]);
  expect(has(w.spool, LOCK)).toBe(false);
});

test('a picked file that may not be on disk gets no picked-up receipt', async () => {
  const w = await world();
  await unsynced(2, () => w.run());
  expect(has(w.spool, 'outbox')).toBe(false);
});

test('a refused record that may not be on disk gets no refusal receipt', async () => {
  const w = await world();
  await w.run();
  const seen = files(w.spool);
  await unsynced(2, () => w.run(LATE));
  expect(files(w.spool)).toEqual(seen);
});

test('a marker that may not be on disk lets no picked file and no receipt go', async () => {
  const w = await world();
  await unsynced(1, () => w.run());
  expect(has(w.spool, 'answers-picked.json')).toBe(false);
  expect(has(w.spool, 'outbox')).toBe(false);
});

// ---- a landed answer is never refused after a crash ----

test('a crash at the refusal receipts, then the answer lands: no refusal goes, and the landed receipt does', async () => {
  const w = await world();
  const id = w.good.answer.id;
  await w.run();
  await crash('the refusal receipts', () => w.run(LATE));
  expect(has(w.spool, MARKER)).toBe(true);
  expect(read(w.spool, RECORD)).toEqual({ [id]: 'too-old' });
  const landing = w.land();
  expect((await w.run(LATE)).code).toBe(0);
  expect(refusals(w.spool)).toEqual([]);
  expect(has(w.spool, MARKER)).toBe(false);
  expect(read(w.spool, RECORD)).toEqual({});
  expect(w.command.landed({ repo: w.repo, spool: w.spool, commit: landing, ids: [id] })).toEqual({ lines: [], code: 0 });
  expect(receipts(w.spool).filter((r) => r.state === 'landed')).toEqual([{ id, state: 'landed', commit: landing, reason: null }]);
});

test('the same for refuse stopped at its receipts', async () => {
  const w = await world();
  const id = w.good.answer.id;
  await w.run();
  w.removeKeys();
  await crash('the refusal receipts', () => w.refuse());
  expect(has(w.spool, MARKER)).toBe(true);
  const landing = w.land();
  expect((await w.run()).code).toBe(0);
  expect(refusals(w.spool)).toEqual([]);
  expect(has(w.spool, MARKER)).toBe(false);
  expect(read(w.spool, RECORD)).toEqual({});
  expect(w.command.landed({ repo: w.repo, spool: w.spool, commit: landing, ids: [id] }).code).toBe(0);
  expect(receipts(w.spool).filter((r) => r.state === 'landed')).toHaveLength(1);
});

test('a crash at the refusal receipts leaves a marker that lists the refused id', async () => {
  const w = await world();
  w.serve(w.planted, w.good);
  await crash('the refusal receipts', () => w.run());
  expect(read(w.spool, MARKER)).toEqual({ refusing: { [w.planted.answer.id]: 'answer-signature' } });
});

// ---- a fresh final refusal and a pickup in one run, stopped at each of their eight steps ----

test.each<[string, number]>([
  ['the refusing marker', 1],
  ['the refused record', 1],
  ['the refusal receipts', 1],
  // The one duplicate the order allows.
  ['the removal of the refusing marker', 2],
  ['the owed marker', 1],
  ['the picked file', 1],
  ['the picked-up receipts', 1],
  ['the removal of the owed marker', 1],
])('a crash at %s: the refusal goes %i time(s), and no receipt is lost', async (at, sent) => {
  const w = await world();
  w.serve(w.planted, w.good);
  await crash(at, () => w.run());
  expect(has(w.spool, LOCK)).toBe(false);
  expect((await w.run()).code).toBe(0);
  const seen = files(w.spool);
  await w.run();
  expect(files(w.spool)).toEqual(seen);
  expect(has(w.spool, MARKER)).toBe(false);
  expect(has(w.spool, OWED)).toBe(false);
  expect(picked(w.spool)).toEqual(bothOf(w));
  expect(read(w.spool, RECORD)).toEqual({ [w.planted.answer.id]: 'answer-signature' });
  const all = receipts(w.spool);
  expect(count(all, w.planted.answer.id, 'not-recorded')).toBe(sent);
  expect(count(all, w.planted.answer.id, 'picked-up')).toBeGreaterThanOrEqual(1);
  expect(count(all, w.good.answer.id, 'picked-up')).toBeGreaterThanOrEqual(1);
});

test('a refusal owed for an answer no longer served is sent once from the record; an id the record lacks is dropped', async () => {
  const w = await world();
  w.serve(w.planted);
  await crash('the refusal receipts', () => w.run());
  rmSync(join(w.spool, 'answers.json'));
  expect(has(w.spool, MARKER)).toBe(true);
  await w.run();
  expect(has(w.spool, MARKER)).toBe(false);
  expect(refusals(w.spool)).toEqual([refusal(w.planted.answer.id, 'answer-signature')]);
  writeFileSync(join(w.spool, MARKER), JSON.stringify({ refusing: { [AWAY]: 'answer-signature' } }));
  await w.run();
  expect(has(w.spool, MARKER)).toBe(false);
  expect(refusals(w.spool)).toHaveLength(1);
});

test('a crash at the picked file leaves a dead id unpicked: the next run picks it, it does not pass, and one receipt of each kind went for it', async () => {
  const w = await world();
  const dead = w.planted.answer.id;
  w.serve(w.planted, w.good);
  await crash('the picked file', () => w.run());
  expect(has(w.spool, 'answers-picked.json')).toBe(false);
  expect(read(w.spool, RECORD)).toEqual({ [dead]: 'answer-signature' });
  expect(count(receipts(w.spool), dead, 'not-recorded')).toBe(1);
  const r = await w.run();
  expect(r.lines.some((l) => l.startsWith(`pass ${dead}`))).toBe(false);
  expect(r.lines).toContain(`not-recorded ${dead} answer-signature`);
  expect(picked(w.spool)).toContain(dead);
  expect(count(receipts(w.spool), dead, 'not-recorded')).toBe(1);
  expect(count(receipts(w.spool), dead, 'picked-up')).toBe(1);
  await w.run();
  expect(count(receipts(w.spool), dead, 'not-recorded')).toBe(1);
  expect(count(receipts(w.spool), dead, 'picked-up')).toBe(1);
});

// ---- refuse cut short after its marker ----

async function cutShort() {
  const w = await world();
  await w.run();
  w.removeKeys();
  await crash('the refused record', () => w.refuse());
  expect(read(w.spool, MARKER)).toEqual({ refusing: { [w.good.answer.id]: 'retired-key' } });
  expect(has(w.spool, RECORD)).toBe(false);
  return w;
}

test('refuse cut short, then the reason clears: the next run passes the answer and sends no refusal', async () => {
  const w = await cutShort();
  w.restoreKeys();
  expect((await w.run()).lines[0]).toBe(passes(w.good));
  expect(refusals(w.spool)).toEqual([]);
  expect(has(w.spool, MARKER)).toBe(false);
  expect(has(w.spool, RECORD)).toBe(false);
});

test('refuse run again after being cut short: one refusal over all runs', async () => {
  const w = await cutShort();
  const id = w.good.answer.id;
  expect(await w.refuse()).toEqual({ lines: [`not-recorded ${id} retired-key`], code: 0 });
  await w.run();
  await w.run(LATE);
  expect(refusals(w.spool)).toEqual([refusal(id, 'retired-key')]);
  expect(has(w.spool, MARKER)).toBe(false);
});

test('refuse cut short, then the answer passes: the fixed line, and nothing left in the marker or the record', async () => {
  const w = await cutShort();
  w.restoreKeys();
  expect(await w.refuse()).toEqual({ lines: ['refused: that answer passes its check now'], code: 2 });
  expect(refusals(w.spool)).toEqual([]);
  expect(has(w.spool, MARKER)).toBe(false);
  expect(has(w.spool, RECORD)).toBe(false);
});

test('a mark on main with the id and other words lands it, after a refuse stopped at its receipts: nothing is sent', async () => {
  const w = await world();
  const id = w.good.answer.id;
  await w.run();
  w.removeKeys();
  await crash('the refusal receipts', () => w.refuse());
  expect(has(w.spool, MARKER)).toBe(true);
  expect(read(w.spool, RECORD)).toEqual({ [id]: 'retired-key' });
  w.land({ answer: { ...w.good.answer, text: 'Other' }, session: w.good.session });
  const seen = files(w.spool);
  await w.run();
  expect(files(w.spool)).toEqual(seen);
  expect(has(w.spool, MARKER)).toBe(false);
  expect(read(w.spool, RECORD)).toEqual({});
});

test('a landed id is dropped from a marker a crash left, and nothing is sent', async () => {
  const w = await world();
  await w.run();
  w.removeKeys();
  await crash('the refusal receipts', () => w.refuse());
  w.land();
  await w.run();
  rmSync(join(w.spool, 'answers.json'), { force: true });
  expect(picked(w.spool)).toEqual([]);
  expect(refusals(w.spool)).toEqual([]);
  expect(has(w.spool, MARKER)).toBe(false);
});

// ---- a git call that fails ----

async function typed(w: World) {
  const out: string[] = [];
  const err: string[] = [];
  const command = commandFor(() => w.of, { repo: w.repo, host: () => HOST });
  const code = await command(['--repo', w.repo, '--now', '2026-12-03T02:00:00Z'], { spool: w.spool, out: (l) => void out.push(l), err: (l) => void err.push(l) });
  return { code, out, err };
}
const FAILED = { code: 1, out: [], err: ['wideawake answers failed\n'] };
function nothingWritten(spool: string): void {
  expect(receipts(spool)).toEqual([]);
  for (const f of [RECORD, MARKER, OWED, 'answers-picked.json']) expect(has(spool, f)).toBe(false);
}
// A world whose main has moved past the commit its answers were built from, so the two are read apart.
async function moved(): Promise<World> {
  const w = await world();
  commit(w.repo, 'past');
  return w;
}

test('one failed read of the question as built stops the run, writes nothing, and the next run passes', async () => {
  const w = await moved();
  hook.failGit = [w.built, QUESTION];
  expect(await typed(w)).toEqual(FAILED);
  expect(hook.failGit).toBeNull();
  nothingWritten(w.spool);
  expect((await w.run()).lines[0]).toBe(passes(w.good));
});

test.each<[string, Record<string, unknown>]>([
  ['exit 128, git fatal', { status: 128, signal: null }],
  ['another non-zero exit', { status: 2, signal: null }],
  ['a signal', { status: null, signal: 'SIGKILL' }],
  ['a timeout', { code: 'ETIMEDOUT', signal: 'SIGTERM' }],
  ['a spawn error', { code: 'ENOENT' }],
])('the listing of the commit as built failing with %s stops the run and writes nothing', async (_name, shape) => {
  const w = await moved();
  hook.failGit = ['ls-tree', w.built];
  hook.failAs = shape;
  expect(await typed(w)).toEqual(FAILED);
  expect(hook.failGit).toBeNull();
  nothingWritten(w.spool);
});

test('a listing that is not the one line asked for stops the run', async () => {
  const w = await moved();
  hook.failGit = ['ls-tree', w.built];
  hook.fakeOut = 'not a listing\n';
  expect(await typed(w)).toEqual(FAILED);
  expect(hook.failGit).toBeNull();
  nothingWritten(w.spool);
});

test('a failed read of the blob after its listing succeeded also stops the run', async () => {
  const w = await moved();
  hook.failGit = ['cat-file', git(w.repo, ['rev-parse', `${w.built}:${QUESTION}`])];
  expect(await typed(w)).toEqual(FAILED);
  expect(hook.failGit).toBeNull();
  nothingWritten(w.spool);
  expect((await w.run()).lines[0]).toBe(passes(w.good));
});

test('a failed read of the key file stops the run and is not an empty list of keys', async () => {
  const w = await world();
  hook.failGit = [KEYS];
  expect(await w.run()).toEqual({ lines: ['cannot read the repository'], code: 1 });
  expect(hook.failGit).toBeNull();
  nothingWritten(w.spool);
  expect((await w.run()).lines[0]).toBe(passes(w.good));
});

test('two lines, a line for another path, or a line cut short stop the run', async () => {
  for (const shape of ['two lines', 'another path', 'cut short']) {
    const w = await moved();
    // The blob is the question's own in every line, so only the lines and the path decide.
    const blob = git(w.repo, ['rev-parse', `${w.built}:${QUESTION}`]);
    const line = (path: string) => `100644 blob ${blob}\t${path}`;
    const out = shape === 'two lines' ? `${line(QUESTION)}\n${line(QUESTION)}\n` : shape === 'another path' ? `${line('other.json')}\n` : line(QUESTION);
    hook.failGit = ['ls-tree', w.built];
    hook.fakeOut = out;
    expect((await typed(w)).code).toBe(1);
    expect(hook.failGit).toBeNull();
    nothingWritten(w.spool);
    disarm();
  }
});

// ---- a landing checked again, stopped around its receipt and the picked file ----

async function passedAndLanded() {
  const w = await world({ again: true });
  await w.run();
  const sha = w.land();
  const id = w.good.answer.id;
  const again = () => w.command.landedAgain({ repo: w.repo, spool: w.spool, commit: sha, ids: [id], hostname: HOST });
  return { w, sha, id, again };
}

// Where the command stops, whether the picked file still holds the answer then, and how many landed receipts have gone
// once the same command has been run to its end.
const STOPS: { at: string; when: 'crashAt' | 'crashAfter'; where: string; held: boolean; sent: number }[] = [
  { at: 'the landed receipts', when: 'crashAt', where: 'before its receipt', held: true, sent: 1 },
  { at: 'the landed receipts', when: 'crashAfter', where: 'between its receipt and the picked file', held: true, sent: 2 },
  { at: 'the picked file', when: 'crashAt', where: 'at the write of the picked file', held: true, sent: 2 },
  { at: 'the picked file', when: 'crashAfter', where: 'just after the write of the picked file', held: false, sent: 2 },
];

test.each(STOPS)('landed stopped $where: the same command again ends it', async ({ at, when, held, sent }) => {
  const { w, sha, id, again } = await passedAndLanded();
  await crash(at, again, when);
  expect(has(w.spool, LOCK)).toBe(false);
  expect(picked(w.spool)).toEqual(held ? [id] : []);
  expect(await again()).toEqual({ lines: [], code: 0 });
  expect(receipts(w.spool).filter((r) => r.state === 'landed')).toEqual(Array(sent).fill({ id, state: 'landed', commit: sha, reason: null }));
  expect(picked(w.spool)).toEqual([]);
  expect(await w.run()).toEqual({ lines: [], code: 0 });
  expect(has(w.spool, LOCK)).toBe(false);
  expect(refusals(w.spool)).toEqual([]);
});

test.each(STOPS)('landed stopped $where: the next run sees what is left, and the receipt is still to be had', async ({ at, when, held, sent }) => {
  const { w, sha, id, again } = await passedAndLanded();
  await crash(at, again, when);
  expect(await w.run()).toEqual({ lines: held ? [`not confirmed ${id} ${sha}`] : [], code: 0 });
  expect(picked(w.spool)).toEqual([]);
  expect(await w.run()).toEqual({ lines: [], code: 0 });
  expect(await again()).toEqual({ lines: [], code: 0 });
  expect(count(receipts(w.spool), id, 'landed')).toBe(sent);
  expect(has(w.spool, LOCK)).toBe(false);
  expect(refusals(w.spool)).toEqual([]);
});

test('a run that stops after it dropped a landed answer: no refusal goes for it, and its receipt is still to be had', async () => {
  const { w, id, again } = await passedAndLanded();
  w.serve(w.good, w.later);
  // The second answer is picked up in the same run, so there is a step left after the picked file.
  await crash('the picked-up receipts', () => w.run());
  expect(has(w.spool, LOCK)).toBe(false);
  expect(picked(w.spool)).toEqual([w.later.answer.id]);
  const next = await w.run();
  expect(next.code).toBe(0);
  // The first answer to the item has landed, so the second one is refused, in the run that was stopped.
  expect(next.lines).toContain(`not-recorded ${w.later.answer.id} answered`);
  expect(count(receipts(w.spool), w.later.answer.id, 'not-recorded')).toBe(1);
  expect(has(w.spool, OWED)).toBe(false);
  expect(count(receipts(w.spool), w.later.answer.id, 'picked-up')).toBe(1);
  expect(count(receipts(w.spool), id, 'not-recorded')).toBe(0);
  expect(await again()).toEqual({ lines: [], code: 0 });
  expect(count(receipts(w.spool), id, 'landed')).toBe(1);
});

test('landed whose receipt may not be on disk keeps the picked file as it was, and the same command again takes the answer out', async () => {
  const { w, sha, id, again } = await passedAndLanded();
  const before = readFileSync(join(w.spool, 'answers-picked.json'));
  await unsynced(1, again);
  expect(hook.events).toEqual(['the landed receipts', `failed: ${OUTBOX}`]);
  expect(has(w.spool, LOCK)).toBe(false);
  expect(readFileSync(join(w.spool, 'answers-picked.json'))).toEqual(before);
  arm();
  expect(await again()).toEqual({ lines: [], code: 0 });
  // The receipt is durable before the answer leaves the picked file.
  expect(hook.events).toEqual(['the landed receipts', OUTBOX, 'the picked file', SPOOL]);
  expect(picked(w.spool)).toEqual([]);
  expect(receipts(w.spool).filter((r) => r.state === 'landed')).toEqual(Array(2).fill({ id, state: 'landed', commit: sha, reason: null }));
});

test('landed with no outbox folder makes its entry in the spool durable before a receipt goes into it', async () => {
  const { w, sha, id, again } = await passedAndLanded();
  const outbox = join(w.spool, 'outbox');
  rmSync(outbox, { recursive: true });
  const before = readFileSync(join(w.spool, 'answers-picked.json'));
  // The first sync is the spool's: the folder is there by then, and nothing is in it.
  await unsynced(1, again);
  expect(hook.events).toEqual([`failed: ${SPOOL}`]);
  expect(readdirSync(outbox)).toEqual([]);
  expect(readFileSync(join(w.spool, 'answers-picked.json'))).toEqual(before);
  rmSync(outbox, { recursive: true });
  arm();
  expect(await again()).toEqual({ lines: [], code: 0 });
  expect(hook.events).toEqual([SPOOL, 'the landed receipts', OUTBOX, 'the picked file', SPOOL]);
  expect(picked(w.spool)).toEqual([]);
  expect(receipts(w.spool)).toEqual([{ id, state: 'landed', commit: sha, reason: null }]);
});

// The folder a real stop leaves is there at the second asking, so the spool is not synced for its entry again. That
// stays so; the events of these two rows say it.
test('landed stopped at the sync of a new outbox folder, the folder left: the same command ends it with one receipt, and does not sync the spool for the folder again', async () => {
  const { w, sha, id, again } = await passedAndLanded();
  rmSync(join(w.spool, 'outbox'), { recursive: true });
  await unsynced(1, again);
  expect(hook.events).toEqual([`failed: ${SPOOL}`]);
  arm();
  expect(await again()).toEqual({ lines: [], code: 0 });
  expect(hook.events).toEqual(['the landed receipts', OUTBOX, 'the picked file', SPOOL]);
  expect(picked(w.spool)).toEqual([]);
  expect(receipts(w.spool)).toEqual([{ id, state: 'landed', commit: sha, reason: null }]);
});

test('a run stopped at the sync of a new outbox folder, the folder left: the next run ends it with one receipt, and does not sync the spool for the folder again', async () => {
  const w = await world();
  await unsynced(3, () => w.run());
  expect(hook.events).toEqual(['the owed marker', SPOOL, 'the picked file', SPOOL, `failed: ${SPOOL}`]);
  expect(readdirSync(join(w.spool, 'outbox'))).toEqual([]);
  arm();
  expect((await w.run()).lines[0]).toBe(passes(w.good));
  expect(hook.events).toEqual(['the picked-up receipts', OUTBOX, 'the removal of the owed marker']);
  expect(receipts(w.spool)).toEqual([pickedUp(w.good.answer.id)]);
});

// ---- after a stop at each step of a pickup, the good answer still passes ----

// `out`: a picked-up receipt was out at the stop, so the site serves the answer no more.
test.each<[string, 'crashAt' | 'crashAfter', boolean]>([
  ['the refusing marker', 'crashAt', false],
  ['the refused record', 'crashAt', false],
  ['the refusal receipts', 'crashAt', false],
  ['the removal of the refusing marker', 'crashAt', false],
  ['the owed marker', 'crashAt', false],
  ['the picked file', 'crashAt', false],
  ['the picked-up receipts', 'crashAt', false],
  ['the picked-up receipts', 'crashAfter', true],
  ['the removal of the owed marker', 'crashAt', true],
])('a stop at %s (%s): the next run passes the good answer and holds its session', async (at, when, out) => {
  const w = await world();
  w.serve(w.planted, w.good);
  await crash(at, () => w.run(), when);
  expect(count(receipts(w.spool), w.good.answer.id, 'picked-up')).toBe(out ? 1 : 0);
  if (out) rmSync(join(w.spool, 'answers.json'));
  const next = await w.run();
  expect(next.code).toBe(0);
  expect(next.lines).toContain(passes(w.good));
  expect(picked(w.spool)).toContain(w.good.answer.id);
  expect(Object.keys((read(w.spool, 'answers-picked.json') as { sessions: object }).sessions)).toContain(w.good.session.id);
});

// ---- more receipts than one outcome file holds ----

// 51 answers, each the good one with its text changed, under ids of their own: all refused for good.
const many = (w: World): Signed[] =>
  Array.from({ length: 51 }, (_, i) => ({ answer: { ...w.planted.answer, id: `${'0'.repeat(22)}1${String(i).padStart(3, '0')}` }, session: w.good.session }));
const without = (spool: string, given: Signed[], state: ReceiptIn['state']): Signed[] => given.filter((g) => count(receipts(spool), g.answer.id, state) === 0);

test('a stop after the first of two files of refusals: the next run leaves no refused answer without its receipt', async () => {
  const w = await world();
  const all = many(w);
  w.serve(...all);
  await crash('the refusal receipts', () => w.run(), 'crashAfter');
  expect(without(w.spool, all, 'not-recorded')).toHaveLength(1);
  expect((await w.run()).code).toBe(0);
  expect(without(w.spool, all, 'not-recorded')).toEqual([]);
  expect(has(w.spool, MARKER)).toBe(false);
});

test('a stop after the first of two files of picked-up receipts: the next run leaves no picked answer without its receipt', async () => {
  const w = await world();
  const all = many(w);
  w.serve(...all);
  await crash('the picked-up receipts', () => w.run(), 'crashAfter');
  const unsent = without(w.spool, all, 'picked-up');
  expect(unsent).toHaveLength(1);
  w.serve(...unsent); // the site serves only what has no receipt
  expect((await w.run()).code).toBe(0);
  expect(without(w.spool, all, 'picked-up')).toEqual([]);
  expect(has(w.spool, OWED)).toBe(false);
});

// ---- the three files a run owes or has refused by, cut short or of the wrong shape ----

test.each<[string, string, string]>([
  [OWED, 'cut short', '{"owed":["0000'],
  [OWED, 'of the wrong shape', '{"owed":"0000"}'],
  [MARKER, 'cut short', '{"refusing":{"0000'],
  [MARKER, 'of the wrong shape', '{"refusing":[]}'],
  [RECORD, 'cut short', '{"0000'],
  [RECORD, 'of the wrong shape', '[]'],
])('%s %s: the fixed line, nothing sent, the file left as it was', async (name, _how, text) => {
  const w = await world();
  await w.run();
  writeFileSync(join(w.spool, name), text);
  const seen = files(w.spool);
  // A day on which the picked answer would be refused, so there is something that could go out.
  expect(await w.run(LATE)).toEqual({ lines: [`refused ${name}`], code: 1 });
  expect(files(w.spool)).toEqual(seen);
  expect(readFileSync(join(w.spool, name), 'utf8')).toBe(text);
  expect(has(w.spool, LOCK)).toBe(false);
});

// ---- a stop in the run that mends an earlier stop ----

test.each<[string, number]>([
  ['the refused record', 1],
  ['the refusal receipts', 1],
  ['the removal of the refusing marker', 2],
])('finishing an owed refusal, stopped at %s: the next run ends it, and the refusal goes %i time(s)', async (at, sent) => {
  const w = await world();
  const id = w.good.answer.id;
  await w.run();
  await crash('the refusal receipts', () => w.run(LATE));
  await crash(at, () => w.run(LATE));
  expect((await w.run(LATE)).code).toBe(0);
  expect(has(w.spool, MARKER)).toBe(false);
  expect(read(w.spool, RECORD)).toEqual({ [id]: 'too-old' });
  expect(refusals(w.spool)).toEqual(Array(sent).fill(refusal(id, 'too-old')));
});

test.each(['the refused record', 'the removal of the refusing marker'])('dropping a landed id, stopped at %s: no refusal ever goes', async (at) => {
  const w = await world();
  await w.run();
  await crash('the refusal receipts', () => w.run(LATE));
  w.land();
  await crash(at, () => w.run(LATE));
  expect((await w.run(LATE)).code).toBe(0);
  await w.run(LATE);
  expect(refusals(w.spool)).toEqual([]);
  expect(has(w.spool, MARKER)).toBe(false);
  expect(read(w.spool, RECORD)).toEqual({});
});

const heldAs = (id: string, sha: string, verb: string, reason: string): string => `not confirmed ${id} ${sha}: main holds it, and the phone ${verb} it as not recorded (${reason})`;

test('a landed id whose refusal is kept, stopped at the removal of the marker: the next run names it, and no refusal ever goes', async () => {
  const w = await world({ again: true });
  const id = w.good.answer.id;
  await w.run();
  w.removeKeys();
  await crash('the refusal receipts', () => w.refuse());
  const sha = w.land();
  await crash('the removal of the refusing marker', () => w.run());
  expect(await w.run()).toEqual({ lines: [heldAs(id, sha, 'may show', 'retired-key')], code: 0 });
  expect(await w.run()).toEqual({ lines: [], code: 0 });
  expect(refusals(w.spool)).toEqual([]);
  expect(has(w.spool, MARKER)).toBe(false);
  expect(read(w.spool, RECORD)).toEqual({ [id]: 'retired-key' });
});

// ---- a landing checked again, on what a stopped run left ----

test('a pickup stopped at its receipts, then the landing accepted: the next run takes the owed marker away, and no picked-up receipt goes any more', async () => {
  const w = await world({ again: true });
  const id = w.good.answer.id;
  await crash('the picked-up receipts', () => w.run());
  const sha = w.land();
  expect(await w.command.landedAgain({ repo: w.repo, spool: w.spool, commit: sha, ids: [id], hostname: HOST })).toEqual({ lines: [], code: 0 });
  expect(has(w.spool, OWED)).toBe(true);
  expect(await w.run()).toEqual({ lines: [], code: 0 });
  expect(has(w.spool, OWED)).toBe(false);
  // Intended: the landed receipt says all the site needs, so the picked-up one is never sent.
  expect(receipts(w.spool)).toEqual([{ id, state: 'landed', commit: sha, reason: null }]);
});

test.each<[string, Record<string, string>]>([
  ['too-old', {}], // the record goes with the landing
  ['retired-key', { kept: 'retired-key' }],
])('a refusal "%s" stopped at its receipts, then landed: refused with that reason, and the next run sends nothing for it', async (reason, left) => {
  const w = await world({ again: true });
  const id = w.good.answer.id;
  await w.run();
  if (reason === 'retired-key') w.removeKeys();
  await crash('the refusal receipts', () => (reason === 'too-old' ? w.run(LATE) : w.refuse()));
  // The reason is gone when the answer lands, so only the record can refuse it.
  if (reason === 'retired-key') w.restoreKeys();
  const sha = w.land();
  const again = () => w.command.landedAgain({ repo: w.repo, spool: w.spool, commit: sha, ids: [id], hostname: HOST });
  const refused = { lines: [`refused ${id} ${reason}`], code: 1 };
  expect(await again()).toEqual(refused);
  const seen = files(w.spool);
  expect(await w.run(LATE)).toEqual({ lines: [heldAs(id, sha, 'may show', reason)], code: 0 });
  expect(await w.run(LATE)).toEqual({ lines: [], code: 0 });
  expect(files(w.spool)).toEqual(seen);
  expect(has(w.spool, MARKER)).toBe(false);
  expect(read(w.spool, RECORD)).toEqual(left.kept === undefined ? {} : { [id]: left.kept });
  // A kept record refuses the second asking too.
  if (left.kept !== undefined) {
    expect(await again()).toEqual(refused);
    expect(files(w.spool)).toEqual(seen);
  }
});

test('two answers to two questions in one landing, stopped between the receipts and the picked file: both leave, each with its receipt', async () => {
  const w = await world({ again: true });
  const other = await w.ask('pot.q2');
  w.serve(w.good, other);
  await w.run();
  const sha = commit(w.repo, `landed\n\n${[...w.marks(w.good), ...w.marks(other)].join('\n')}`);
  const ids = [w.good.answer.id, other.answer.id];
  const again = () => w.command.landedAgain({ repo: w.repo, spool: w.spool, commit: sha, ids, hostname: HOST });
  await crash('the landed receipts', again, 'crashAfter');
  expect(picked(w.spool)).toEqual([...ids].sort());
  expect(await again()).toEqual({ lines: [], code: 0 });
  expect(picked(w.spool)).toEqual([]);
  for (const id of ids) expect(count(receipts(w.spool), id, 'landed')).toBe(2);
});

test('a run stopped at the picked file while it drops a landed answer: the next run still says it was not confirmed', async () => {
  const { w, sha, id } = await passedAndLanded();
  await crash('the picked file', () => w.run());
  expect(picked(w.spool)).toEqual([id]);
  expect(await w.run()).toEqual({ lines: [`not confirmed ${id} ${sha}`], code: 0 });
});

test('the last sync of a landing fails: the fixed line, and the same command ends it', async () => {
  const { w, id, again } = await passedAndLanded();
  await unsynced(2, again);
  expect(hook.events).toEqual(['the landed receipts', OUTBOX, 'the picked file', `failed: ${SPOOL}`]);
  expect(has(w.spool, LOCK)).toBe(false);
  expect(await again()).toEqual({ lines: [], code: 0 });
  expect(picked(w.spool)).toEqual([]);
  expect(count(receipts(w.spool), id, 'landed')).toBe(2);
});

// ---- what a kill leaves, and a run with nothing to do ----

test('a lock and a cut-short temporary file left by a kill: the line of the lock, and without the lock the same receipts', async () => {
  const w = await world();
  await crash('the picked file', () => w.run());
  mkdirSync(join(w.spool, LOCK));
  const cut = join(w.spool, '.answers-picked.json.4242.0a1b2c3d.tmp');
  writeFileSync(cut, '{"answers":{"0000');
  expect(await w.run()).toEqual({ lines: ['another wideawake answers run holds the lock; a lock left by a crash is removed by hand by the lead'], code: 1 });
  expect(receipts(w.spool)).toEqual([]);
  rmSync(join(w.spool, LOCK), { recursive: true });
  expect((await w.run()).lines[0]).toBe(passes(w.good));
  expect(receipts(w.spool)).toEqual([pickedUp(w.good.answer.id)]);
  expect(picked(w.spool)).toEqual([w.good.answer.id]);
});

test('a run that writes nothing syncs nothing', async () => {
  const w = await world();
  await w.run();
  arm();
  expect((await w.run()).code).toBe(0);
  expect(hook.events).toEqual([]);
  expect(hook.syncs).toBe(0);
});
