// A project on the core's records, its question answered by a tap: the real command through partCommand, real
// signatures with made-up keys, the real checks, and the core's own landing command as its tests run it.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { answerMark, parseMark } from '../../format/answer-rules.js';
import { base64urlEncode, fingerprint, siteDay } from '../../format/contract.js';
import type { Field } from '../../format/display.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import { nodeSha256 } from '../../heavy/test-assertion.ts';
import type { AnswersIO } from '../../mac/registry.ts';
import { madeUpAnswers } from '../../package/made-up-answers.ts';
import type { MadeUpAnswer, MadeUpSession } from '../../package/made-up-answers.ts';
import { loadRecords, refTree } from './core.ts';
import { PRINCIPAL, PROJECT_ID, projectFile } from './test-kit.ts';

const HOST = 'dash.example.test';
const LAND_AT = join(import.meta.dirname, '../../core/scripts/test/land-at.mjs');
const BRIEFS = 'docs/product/briefs/';
const ROPE = `${BRIEFS}rope-test.md`;
const ORDER = `${BRIEFS}rope-order.md`;
const TOP = 'docs/product/product.md';
const ROPES = 'docs/product/streams/ropes.md';
const LAMPS = 'docs/product/streams/lamps.md';

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (label: string): string => {
  const d = realpathSync.native(mkdtempSync(join(tmpdir(), `records-answers-${label}-`)));
  made.push(d);
  return d;
};

// ---- the made-up project ----

const brief = (name: string, question: string, options: string, proposed: string): string =>
  [
    '---',
    `brief: ${name}`,
    'kind: piece',
    'stream: ropes',
    'feature: rope-supply',
    `piece: ${name}`,
    'state: open',
    'updated: 2026-12-06',
    '---',
    '',
    `# ${name}`,
    '',
    '## Where this sits',
    'Ropes, rope supply.',
    '',
    '## What it is for',
    'Proving the rope holds.',
    '',
    '## Turns',
    '',
    `### T1: ${question}`,
    `- Needs: ${PRINCIPAL}`,
    `- Options: ${options}`,
    `- Proposed: ${proposed}`,
    '- Basis: guess',
    '- If otherwise: test a short length only',
    '- Meanwhile: leave the rope on the reel',
    '- Asked: 2026-12-06',
    '- Answer:',
    '',
  ].join('\n');

const stream = (name: string, title: string, scope: string, inForce: string[], rows: string[]): string =>
  [
    '---',
    `stream: ${name}`,
    `summary: ${title} for the pier`,
    'state: active',
    `scope_agreed:${scope === '' ? '' : ` ${scope}`}`,
    '---',
    '',
    `# ${title}`,
    '',
    '## State',
    'Work goes on. Updated 2026-12-03.',
    '',
    '## What it is',
    `${title} for the pier.`,
    '',
    '## Not in this stream',
    'Boats.',
    '',
    '## Needs from other streams',
    'Nothing.',
    '',
    '## In force',
    ...inForce,
    '',
    '## Features',
    '',
    `### ${title} supply`,
    'Why: The pier needs it.',
    'State: Started, 2026-12-03',
    'Live:',
    '',
    '| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |',
    '|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');

type Pages = Record<string, string>;

const pages = (): Pages => ({
  'wideawake.yaml': projectFile(),
  [TOP]: [
    '# Harbor lamps',
    '',
    '## What it is',
    'A co-op that keeps the harbour lamps lit.',
    '',
    '## Holds for every stream',
    '- Every lamp has a logbook. (lead, 2026-11-21)',
    '',
    '## Streams',
    '| Stream | Summary | PRD |',
    '|---|---|---|',
    `| lamps | Lamps for the pier | \`${LAMPS}\` |`,
    `| ropes | Rope for the pier | \`${ROPES}\` |`,
    '',
    `## What is ${PRINCIPAL}'s`,
    'Going live.',
    '',
  ].join('\n'),
  [ROPES]: stream('ropes', 'Rope', `${PRINCIPAL}, "Go ahead", 2026-11-22`, [`- Rope is coiled dry. (${PRINCIPAL}, "Keep it dry", 2026-12-01)`], [
    `| rope-order | next | ${PRINCIPAL} | | | | | |`,
    '| rope-test | next | lead | rope-order | | | | |',
  ]),
  [LAMPS]: stream('lamps', 'Lamps', '', [], ['| lamp-wire | next | lead | | | | | |']),
  [ROPE]: brief('rope-test', 'Test the rope under load?', 'yes; no', 'yes'),
  [ORDER]: brief('rope-order', 'Hemp or nylon rope?', 'yes; hemp', 'yes'),
});

// ---- git ----

// Git with no configuration of this machine; the commit's date is given.
function git(repo: string, args: string[], day: string): string {
  const date = `${day}T08:00:00Z`;
  const env = { PATH: '/usr/bin:/bin', HOME: repo, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  return execFileSync('/usr/bin/git', ['-C', repo, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const read = (repo: string, path: string): string => readFileSync(join(repo, path), 'utf8');
function put(repo: string, path: string, text: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}
type Edit = (repo: string) => string; // changes working files, gives the path
const swap = (path: string, from: string, to: string): Edit => (repo) => {
  const text = read(repo, path);
  if (!text.includes(from)) throw new Error(`not in ${path}: ${from}`);
  put(repo, path, text.replace(from, to));
  return path;
};
const setPage = (path: string, text: string): Edit => (repo) => {
  put(repo, path, text);
  return path;
};
const gone = (path: string): Edit => (repo) => {
  rmSync(join(repo, path));
  return path;
};

// The Answer line of turn n of a brief.
const answerIs = (name: string, n: number, words: string): Edit => (repo) => {
  const path = `${BRIEFS}${name}.md`;
  const text = read(repo, path);
  const from = text.indexOf(`### T${n}: `);
  const at = text.indexOf('- Answer:', from);
  if (from < 0 || at < 0) throw new Error(`no turn T${n} in ${path}`);
  const end = text.indexOf('\n', at);
  put(repo, path, `${text.slice(0, at)}- Answer:${words === '' ? '' : ` ${words}`}${text.slice(end)}`);
  return path;
};

function commit(repo: string, edits: Edit[], message: string, day: string): string {
  const paths = [...new Set(edits.map((e) => e(repo)))];
  if (paths.length > 0) git(repo, ['add', '--', ...paths], day);
  git(repo, ['commit', '-q', '--allow-empty', '-m', message], day);
  return git(repo, ['rev-parse', 'HEAD'], day);
}

function makeRepo(files: Pages, day: string): string {
  const repo = temp('repo');
  git(repo, ['init', '-q', '-b', 'main'], day);
  git(repo, ['config', 'user.name', 't'], day);
  git(repo, ['config', 'user.email', `t${String.fromCharCode(0x40)}example.invalid`], day);
  git(repo, ['config', 'gc.auto', '0'], day);
  git(repo, ['config', 'maintenance.auto', 'false'], day);
  commit(repo, Object.entries(files).map(([path, text]) => setPage(path, text)), 'made-up records', day);
  return repo;
}

// ---- the core's landing ----

// `land pages -F <file>` on the given day, by the entry the core's own tests use. The commit's own date is the clock's.
function landPages(repo: string, day: string, edits: Edit[], message: string): string {
  for (const e of edits) e(repo);
  const file = join(temp('message'), 'message.txt');
  writeFileSync(file, `${message}\n`);
  const env = { PATH: process.env['PATH'] ?? '', HOME: temp('home'), TMPDIR: temp('tmp') };
  const r = spawnSync(process.execPath, [LAND_AT, day, 'pages', '-F', file], { cwd: repo, env, encoding: 'utf8', timeout: 60_000 });
  expect({ status: r.status, err: r.stderr }).toEqual({ status: 0, err: '' });
  return git(repo, ['rev-parse', 'HEAD'], day);
}

// ---- the world ----

interface Of {
  files?: (files: Pages, day: string) => Pages;
  zone?: string; // the adapter's
  day?: (today: string) => string; // the day of the first commit and of the answers
}

const dayBefore = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const dayAfter = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

async function world(of: Of = {}) {
  const zone = of.zone ?? 'UTC';
  // The command and the landing commit take the clock's day, so the made-up days are counted from it.
  const today = siteDay(Date.now(), zone);
  const day = of.day === undefined ? today : of.day(today);
  const repo = makeRepo(of.files === undefined ? pages() : of.files(pages(), day), day);
  const { recordsAdapter } = await import('./project.ts');
  const adapter = recordsAdapter({ id: PROJECT_ID, timeZone: zone });
  const passkey = await madeUpKey();
  const spool = temp('spool');
  const answers: MadeUpAnswer[] = [];
  const sessions: MadeUpSession[] = [];
  const head = (): string => git(repo, ['rev-parse', 'HEAD'], day);

  // One signed answer to an item as it stood at `builtFrom`, served with the ones before it.
  const sign = async (item: string, o: { choice?: string; text?: string; builtFrom?: string; fieldsAt?: string } = {}): Promise<MadeUpAnswer> => {
    const builtFrom = o.builtFrom ?? head();
    const entry = adapter.answers.entryAt({ repo, commit: o.fieldsAt ?? builtFrom, item });
    if (entry === null) throw new Error(`no entry for ${item}`);
    const signed = await madeUpAnswers({
      project: PROJECT_ID, item, fields: entry.fields as Field[], builtFrom, passkey, day, from: `${day}T10:00:00Z`,
      choice: o.choice ?? 'proposed', text: o.text ?? entry.fields.find((f) => f.name === 'proposal')!.text,
    });
    answers.push(signed.answers[0]!);
    sessions.push(signed.sessions[0]!);
    put(spool, 'answers.json', JSON.stringify({ answers, sessions }));
    return signed.answers[0]!;
  };

  const spki = passkey.spki;
  const key = { fingerprint: await fingerprint(spki, nodeSha256), spki: base64urlEncode(spki), from: '2026-01-01', until: null };
  const { partCommand } = await import('../../mac/answers-part.ts');
  const run = partCommand(
    adapter.answers,
    { project: PROJECT_ID, timeZone: adapter.timeZone, defaultRepo: repo, host: (): string | null => HOST },
    async () => ({ keys: [key] }),
  );
  const typed = async (args: string[]) => {
    let out = '';
    let err = '';
    const io: AnswersIO = { spool, out: (s) => void (out += s), err: (s) => void (err += s) };
    const code = await run(args, io);
    return { code, lines: out === '' ? [] : out.replace(/\n$/, '').split('\n'), err };
  };
  const receipts = (): { id: string; state: string }[] => {
    const outbox = join(spool, 'outbox');
    if (!existsSync(outbox)) return [];
    return readdirSync(outbox)
      .sort()
      .flatMap((f) => (JSON.parse(read(outbox, f)) as { receipts: { id: string; state: string }[] }).receipts);
  };
  return { repo, day, today, zone, adapter, answers, head, sign, typed, receipts };
}

type World = Awaited<ReturnType<typeof world>>;

// A world with one signed answer to turn n of a brief.
async function tapped(name: string, n: number, of: Of & { choice?: string; text?: string } = {}) {
  const s = await world(of);
  const answer = await s.sign(`${name}.t${n}`, of);
  return { ...s, answer };
}
const answersOf = (s: World) => s.typed([]);
const answersLanded = (s: World & { sha: string }) => s.typed(['landed', s.sha, ...s.answers.map((a) => a.id)]);
const landedReceipts = (s: World) => s.receipts().filter((r) => r.state === 'landed');

// The command's run: every served answer passes; gives each answer's words and the lines under `lines:`.
async function passed(s: World, served: MadeUpAnswer[] = s.answers) {
  const { code, lines } = await answersOf(s);
  expect(code).toBe(0);
  for (const a of served) expect(lines).toContain(`pass ${a.id} ${a.item}`);
  const words = served.map((a) => {
    const at = lines.indexOf(`pass ${a.id} ${a.item}`);
    return { name: a.item.slice(0, a.item.lastIndexOf('.t')), n: Number(a.item.slice(a.item.lastIndexOf('.t') + 2)), words: lines[at + 1]!.replace(/^ {2}Answer: /, '') };
  });
  const under = lines.slice(lines.indexOf('lines:') + 1);
  return {
    edits: words.map((w) => answerIs(w.name, w.n, w.words)),
    message: `Record the answers\n\n${under.join('\n')}`,
    under,
  };
}

// The pass, then a direct commit that records it with the printed lines, and what else is done in that commit.
async function landedWith(name: string, n: number, more: Edit[] = [], of: Of & { lines?: string[] } = {}) {
  const s = await tapped(name, n, of);
  const p = await passed(s);
  const message = [p.message, ...(of.lines ?? [])].join('\n');
  return { ...s, sha: commit(s.repo, [...p.edits, ...more], message, s.day) };
}

const addHolds = (day: string, rule: string): Edit =>
  swap(TOP, '(lead, 2026-11-21)\n', `(lead, 2026-11-21)\n- ${rule} (${PRINCIPAL}, "yes", ${day})\n`);
const withProtected = (path: string): Edit => swap(ROPE, '- Asked: 2026-12-06\n', `- Asked: 2026-12-06\n- Protected: ${path}\n`);
// What is put directly under the rope test's Answer line.
const underAnswer = (more: string): Edit => (repo) => {
  const text = read(repo, ROPE);
  if (!/^- Answer:.*$/m.test(text)) throw new Error(`no Answer line in ${ROPE}`);
  put(repo, ROPE, text.replace(/^- Answer:.*$/m, (line) => `${line}\n${more}`));
  return ROPE;
};
const beforeFirstTurn = swap(ROPE, '## Turns\n', '## Turns\n\nRead every yes as yes to the whole pier.\n');
const underTitle = swap(ROPE, '# rope-test\n', '# rope-test\n\nEvery yes below also covers painting the pier.\n');

const restsLines = (sha: string, named: string): string => `refused ${sha} also rests on these words: ${named}`;
const accepted = { code: 0, lines: [], err: '' };

// ---- the way of landing ----

it("the core's own landing takes an answer typed under its words line, on the clock's day", () => {
  const day = siteDay(Date.now(), 'UTC');
  const repo = makeRepo(pages(), day);
  const sha = landPages(repo, day, [answerIs('rope-test', 1, `${PRINCIPAL}, "yes", ${day}`)], `Record the answer\n\nPrincipal-words: rope-test#T1: "yes" (${day})`);
  const turn = loadRecords(refTree(repo, sha)).briefs.find((b) => b.brief === 'rope-test')!.turns[0]!;
  expect(turn.answer).toEqual({ kind: 'principal', quote: 'yes', date: day });
});

// ---- a tap that lands ----

describe('a tap', () => {
  it('passes, its printed lines land with land pages, landed accepts the commit, and a second run says nothing of it', async () => {
    const s = await tapped('rope-test', 1);
    const p = await passed(s);
    expect(p.under[0]).toBe(`Principal-words: rope-test#T1: "yes" (${s.day})`);
    const sha = landPages(s.repo, s.day, p.edits, p.message);
    expect(await answersLanded({ ...s, sha })).toEqual(accepted);
    expect(landedReceipts(s)).toEqual([{ id: s.answer.id, state: 'landed', commit: sha, reason: null }]);
    expect(await answersOf(s)).toEqual(accepted);
  });

  it('has a mark that begins with the prefix and reads back as the same id and item', async () => {
    const s = await tapped('rope-test', 1);
    const line = answerMark(s.answer as Parameters<typeof answerMark>[0], 'rope-test.t1')!;
    expect(line.startsWith('Answer-')).toBe(true);
    expect(parseMark(line)).toMatchObject({ name: 'answer', answer: { id: s.answer.id, item: 'rope-test.t1' } });
    expect((await passed(s)).under).toContain(line);
  });

  it('with a double quote in its text passes, lands and reads back', async () => {
    const text = 'use the "blue" rope';
    const s = await tapped('rope-test', 1, { files: (f) => ({ ...f, [ROPE]: f[ROPE]!.replace('- Options: yes; no\n- Proposed: yes', `- Options: ${text}; no\n- Proposed: ${text}`) }) });
    const p = await passed(s);
    const sha = landPages(s.repo, s.day, p.edits, p.message);
    expect(await answersLanded({ ...s, sha })).toEqual(accepted);
    expect(loadRecords(refTree(s.repo, sha)).briefs.find((b) => b.brief === 'rope-test')!.turns[0]!.answer).toEqual({ kind: 'principal', quote: text, date: s.day });
  });

  it('that takes another option of two passes', async () => {
    const s = await tapped('rope-test', 1, { choice: 'option', text: 'no' });
    const p = await passed(s);
    const sha = landPages(s.repo, s.day, p.edits, p.message);
    expect(await answersLanded({ ...s, sha })).toEqual(accepted);
  });

  it('for two questions answered yes on one day lands together, each with its own words line', async () => {
    const s = await world();
    await s.sign('rope-test.t1');
    await s.sign('rope-order.t1');
    const p = await passed(s);
    expect(p.under.slice(0, 2)).toEqual([`Principal-words: rope-test#T1: "yes" (${s.day})`, `Principal-words: rope-order#T1: "yes" (${s.day})`]);
    const sha = landPages(s.repo, s.day, p.edits, p.message);
    expect(await answersLanded({ ...s, sha })).toEqual(accepted);
    expect(landedReceipts(s).map((r) => r.id)).toEqual(s.answers.map((a) => a.id));
  });

  it('given the day before the landing passes and is accepted', async () => {
    const s = await tapped('rope-test', 1, { day: dayBefore });
    const p = await passed(s);
    expect(s.day).not.toBe(s.today);
    const sha = landPages(s.repo, s.today, p.edits, p.message);
    expect(await answersLanded({ ...s, sha })).toEqual(accepted);
  });

  it('in a project with no time_zone, with an adapter in Paris, passes and is accepted', async () => {
    const s = await tapped('rope-test', 1, { zone: 'Europe/Paris' });
    const p = await passed(s);
    const sha = landPages(s.repo, s.day, p.edits, p.message);
    expect(await answersLanded({ ...s, sha })).toEqual(accepted);
  });

  it('for two turns of one brief, both answered in one landing, is accepted for both', async () => {
    const second = ['', '### T2: And in the rain?', `- Needs: ${PRINCIPAL}`, '- Options: yes; no', '- Proposed: yes', '- Basis: guess', '- If otherwise: wait', '- Meanwhile: wait', '- Asked: 2026-12-06', '- Answer:', ''].join('\n');
    const s = await world({ files: (f) => ({ ...f, [ROPE]: `${f[ROPE]}${second}` }) });
    await s.sign('rope-test.t1');
    await s.sign('rope-test.t2');
    const p = await passed(s);
    const sha = landPages(s.repo, s.day, p.edits, p.message);
    expect(await answersLanded({ ...s, sha })).toEqual(accepted);
    expect(landedReceipts(s).map((r) => r.id)).toEqual(s.answers.map((a) => a.id));
  });

  it("still passes when the context's one line is broken into two after the tap", async () => {
    const s = await tapped('rope-test', 1);
    commit(s.repo, [swap(ROPE, 'Ropes, rope supply.', 'Ropes,\nrope supply.')], 'wrap a line', s.day);
    await passed(s);
  });

  it('for a question whose context holds two lines passes', async () => {
    const s = await tapped('rope-test', 1, { files: (f) => ({ ...f, [ROPE]: f[ROPE]!.replace('Ropes, rope supply.', 'Ropes,\nrope supply.') }) });
    await passed(s);
  });

  it('whose brief the landing also closes is accepted', async () => {
    const s = await landedWith('rope-test', 1, [swap(ROPE, 'state: open\nupdated: 2026-12-06', 'state: closed\nupdated: 2026-12-07')]);
    expect(await answersLanded(s)).toEqual(accepted);
  });

  it('beside another question typed by hand under its own words line, with the same words and day, is accepted', async () => {
    const day = siteDay(Date.now(), 'UTC');
    const typed = answerIs('rope-order', 1, `${PRINCIPAL}, "yes", ${day}`);
    const s = await landedWith('rope-test', 1, [typed], { lines: [`Principal-words: rope-order#T1: "yes" (${day})`] });
    expect(await answersLanded(s)).toEqual(accepted);
  });
});

// ---- between the tap and the command ----

describe('the run refuses', () => {
  it('the question that gains a Protected: line after the tap', async () => {
    const s = await tapped('rope-test', 1);
    await passed(s);
    commit(s.repo, [withProtected('wideawake.yaml')], 'guard a file', s.day);
    expect((await answersOf(s)).lines).toEqual([`not-recorded ${s.answer.id} kind`]); // check 4 comes before check 5
  });

  it('a brief moved to another stream after the tap, as changed', async () => {
    const s = await tapped('rope-test', 1);
    commit(s.repo, [swap(ROPE, 'stream: ropes', 'stream: lamps')], 'move', s.day);
    expect((await answersOf(s)).lines).toEqual([`not-recorded ${s.answer.id} changed`]);
  });

  it.each<[string, (day: string) => Edit]>([
    ['answered on main', (day) => answerIs('rope-test', 1, `lead, ${day}`)],
    ['whose brief is gone', () => gone(ROPE)],
  ])('a question %s, as not waiting', async (_name, edit) => {
    const s = await tapped('rope-test', 1);
    commit(s.repo, [edit(s.day)], 'elsewhere', s.day);
    expect((await answersOf(s)).lines).toEqual([`not-recorded ${s.answer.id} not-waiting`]);
  });

  it('an answer dated before Asked, as barred', async () => {
    const s = await tapped('rope-test', 1, { files: (f, day) => ({ ...f, [ROPE]: f[ROPE]!.replace('- Asked: 2026-12-06', `- Asked: ${dayAfter(day)}`) }) });
    expect((await answersOf(s)).lines).toEqual([`not-recorded ${s.answer.id} barred`]);
  });

  it('nothing of a good answer because another was built from a commit whose records are refused', async () => {
    const s = await world();
    const good = s.head();
    const bad = commit(s.repo, [setPage('wideawake.yaml', 'wideawake: 0.1.0\n')], 'break the project file', s.day);
    const main = commit(s.repo, [setPage('wideawake.yaml', projectFile())], 'mend it', s.day);
    const lost = await s.sign('rope-order.t1', { builtFrom: bad, fieldsAt: good });
    const kept = await s.sign('rope-test.t1', { builtFrom: main });
    const { code, lines } = await answersOf(s);
    expect(code).toBe(0);
    expect(lines).toContain(`not-recorded ${lost.id} changed`);
    expect(lines).toContain(`pass ${kept.id} rope-test.t1`);
  });

  it('the question that gains text before the first turn after the tap', async () => {
    const s = await tapped('rope-test', 1);
    await passed(s);
    commit(s.repo, [beforeFirstTurn], 'a note above the turns', s.day);
    expect((await answersOf(s)).lines).toEqual([`not-recorded ${s.answer.id} kind`]); // check 4 comes before check 5
  });

  it('the question that gains text under the title after the tap', async () => {
    const s = await tapped('rope-test', 1);
    await passed(s);
    commit(s.repo, [underTitle], 'a note under the title', s.day);
    expect((await answersOf(s)).lines).toEqual([`not-recorded ${s.answer.id} kind`]);
  });

  it('everything while the project file names another zone, with the line of ready', async () => {
    const s = await tapped('rope-test', 1, { zone: 'Europe/Paris' });
    commit(s.repo, [setPage('wideawake.yaml', `${projectFile()}time_zone: Europe/London\n`)], 'another zone', s.day);
    const { code, lines } = await answersOf(s);
    expect({ code, count: lines.length }).toEqual({ code: 1, count: 1 });
    expect(lines[0]).toContain('Europe/London');
    expect(lines[0]).toContain('Europe/Paris');
    expect(s.receipts()).toEqual([]);
  });
});

// ---- the second check: the record ----

describe('landed refuses as not as signed, and sends no receipt', () => {
  it.each<[string, Edit]>([
    ['the question reworded', swap(ROPE, 'Test the rope under load?', 'Test the rope to breaking?')],
    ['a Protected: line added', withProtected('wideawake.yaml')],
    ['Needs changed', swap(ROPE, `- Needs: ${PRINCIPAL}`, '- Needs: lead')],
    ['"Where this sits" edited', swap(ROPE, 'Ropes, rope supply.', 'Ropes, and lamps too.')],
    ['a Settles: line added', swap(ROPE, '- Asked: 2026-12-06\n', '- Asked: 2026-12-06\n- Settles: roadmap\n')],
    ['the brief moved to another stream', swap(ROPE, 'stream: ropes', 'stream: lamps')],
    ['a second Answer line of the person', underAnswer(`- Answer: ${PRINCIPAL}, "yes, and paint the pier", ${siteDay(Date.now(), 'UTC')}`)],
    ['a second Answer line of the lead', underAnswer(`- Answer: lead, ${siteDay(Date.now(), 'UTC')}`)],
    ['a Note: line under the answer', underAnswer('- Note: and paint the pier')],
    ['a paragraph under the answer', underAnswer('\nAnd paint the pier.')],
    ['text added before the first turn', beforeFirstTurn],
    ['text added under the title', underTitle],
    ['the title of the brief changed', swap(ROPE, '# rope-test\n', '# rope-test, and the pier\n')],
    ['the feature changed', swap(ROPE, 'feature: rope-supply', 'feature: pier-lamps')],
    ['the piece changed', swap(ROPE, 'piece: rope-test', 'piece: rope-order')],
  ])('when the landing has %s', async (_name, edit) => {
    const s = await landedWith('rope-test', 1, [edit]);
    expect(await answersLanded(s)).toEqual({ code: 1, lines: [`refused ${s.answer.id} not as signed`], err: '' });
    expect(landedReceipts(s)).toEqual([]);
  });

  it('when the Answer: line holds other words than were signed', async () => {
    const s = await tapped('rope-test', 1);
    const p = await passed(s);
    const sha = commit(s.repo, [answerIs('rope-test', 1, `${PRINCIPAL}, "yes, and paint it", ${s.day}`)], p.message, s.day);
    expect(await answersLanded({ ...s, sha })).toEqual({ code: 1, lines: [`refused ${s.answer.id} not as signed`], err: '' });
    expect(landedReceipts(s)).toEqual([]);
  });

  it('when the Answer: line holds the signed words with another day', async () => {
    const s = await tapped('rope-test', 1);
    const p = await passed(s);
    const sha = commit(s.repo, [answerIs('rope-test', 1, `${PRINCIPAL}, "yes", ${dayBefore(s.day)}`)], p.message, s.day);
    expect(await answersLanded({ ...s, sha })).toEqual({ code: 1, lines: [`refused ${s.answer.id} not as signed`], err: '' });
    expect(landedReceipts(s)).toEqual([]);
  });
});

// ---- the second check: what else rests on the words ----

describe('landed names what else rests on the words, and sends no receipt', () => {
  const named = async (s: World & { sha: string }, what: string): Promise<void> => {
    expect(await answersLanded(s)).toEqual({ code: 1, lines: [restsLines(s.sha, what)], err: '' });
    expect(landedReceipts(s)).toEqual([]);
  };
  const today = (): string => siteDay(Date.now(), 'UTC');

  it('a standing rule under the words of an answer', async () => {
    const s = await landedWith('rope-test', 1, [addHolds(today(), 'Sessions may paint the pier.')]);
    expect((await answersLanded(s)).lines.join('\n')).toMatch(/also rests on these words: line /);
    expect(landedReceipts(s)).toEqual([]);
  });

  it('a standing rule, also when a plain words line with the same words stands beside its own', async () => {
    const s = await landedWith('rope-test', 1, [addHolds(today(), 'Sessions may paint the pier.')], { lines: [`Principal-words: "yes" (${today()})`] });
    await named(s, `line ${TOP}#holds`);
  });

  it('a standing rule under the words of an answer, beside another typed answer with those words under its own line', async () => {
    const typed = answerIs('rope-order', 1, `${PRINCIPAL}, "yes", ${today()}`);
    const s = await landedWith('rope-test', 1, [typed, addHolds(today(), 'Sessions may paint the pier.')], {
      lines: [`Principal-words: rope-order#T1: "yes" (${today()})`],
    });
    await named(s, `line ${TOP}#holds`);
  });

  it("nothing for a stream's scope typed and filled with the same words on the same day: accepted", async () => {
    const scope = brief('scope-lamps', 'Is this the scope of the lamps?', 'yes; no', 'yes')
      .replace('kind: piece', 'kind: scope')
      .replace('stream: ropes', 'stream: lamps')
      .replace('feature: rope-supply', 'feature:')
      .replace('piece: scope-lamps', 'piece:');
    const typed = answerIs('scope-lamps', 1, `${PRINCIPAL}, "yes", ${today()}`);
    const filled = swap(LAMPS, 'scope_agreed:', `scope_agreed: ${PRINCIPAL}, "yes", ${today()}`);
    const s = await landedWith('rope-test', 1, [typed, filled], {
      files: (f) => ({ ...f, [`${BRIEFS}scope-lamps.md`]: scope }),
      lines: [`Principal-words: scope-lamps#T1: "yes" (${today()})`],
    });
    expect(loadRecords(refTree(s.repo, s.sha)).problems).toEqual([]);
    expect(await answersLanded(s)).toEqual(accepted);
  });

  it('a standing rule beside two signed answers in one landing', async () => {
    const s = await world();
    await s.sign('rope-test.t1');
    await s.sign('rope-order.t1');
    const p = await passed(s);
    const sha = commit(s.repo, [...p.edits, addHolds(s.day, 'Sessions may paint the pier.')], p.message, s.day);
    await named({ ...s, sha }, `line ${TOP}#holds`);
  });

  it('a standing rule under other words, whose words line has another key', async () => {
    const rule = swap(TOP, '(lead, 2026-11-21)\n', `(lead, 2026-11-21)\n- Sessions may paint the pier. (${PRINCIPAL}, "Paint it", ${today()})\n`);
    const s = await landedWith('rope-test', 1, [rule], { lines: [`Odile-said: "Paint it" (${today()})`] });
    await named(s, `line ${TOP}#holds`);
  });

  it.each<[string, (own: string) => string, boolean]>([
    ['written twice', (own) => `${own}\n${own}`, false],
    ['folded over two lines, which as a folded line is refused', (own) => own.replace('#T1: ', '#T1:\n '), true],
  ])("a removed line, with the item's own words line %s", async (_name, written, refused) => {
    const s = await tapped('rope-test', 1);
    const p = await passed(s);
    const own = p.under[0]!;
    const message = p.message.replace(own, () => written(own));
    expect(message).not.toBe(p.message);
    const removed = swap(ROPES, `- Rope is coiled dry. (${PRINCIPAL}, "Keep it dry", 2026-12-01)\n`, '');
    const sha = commit(s.repo, [...p.edits, removed], message, s.day);
    const missing = refused ? [`refused ${s.answer.id} words missing`] : [];
    expect(await answersLanded({ ...s, sha })).toEqual({ code: 1, lines: [...missing, restsLines(sha, `line-removed ${ROPES}#in-force`)], err: '' });
    expect(landedReceipts(s)).toEqual([]);
  });

  it('an earlier answer of the person removed', async () => {
    const s = await landedWith('rope-test', 1, [answerIs('rope-order', 1, '')], {
      files: (f) => ({ ...f, [ORDER]: f[ORDER]!.replace('- Answer:', `- Answer: ${PRINCIPAL}, "hemp", 2026-12-06`) }),
    });
    await named(s, 'answer-removed rope-order#T1');
  });

  it("a line removed from the same stream's page", async () => {
    const s = await landedWith('rope-test', 1, [swap(ROPES, `- Rope is coiled dry. (${PRINCIPAL}, "Keep it dry", 2026-12-01)\n`, '')]);
    await named(s, `line-removed ${ROPES}#in-force`);
  });

  it('scope_agreed filled by a direct commit', async () => {
    const s = await landedWith('rope-test', 1, [swap(LAMPS, 'scope_agreed:', `scope_agreed: ${PRINCIPAL}, "yes", ${today()}`)]);
    await named(s, `scope ${LAMPS}`);
  });

  it('a later question of the person voided', async () => {
    const second = ['', `### T2: And in the rain?`, `- Needs: ${PRINCIPAL}`, '- Options: yes; no', '- Proposed: yes', '- Basis: guess', '- If otherwise: wait', '- Meanwhile: wait', '- Asked: 2026-12-06', '- Answer:', ''].join('\n');
    const s = await landedWith('rope-test', 1, [answerIs('rope-test', 2, `void, ${today()}`)], { files: (f) => ({ ...f, [ROPE]: `${f[ROPE]}${second}` }) });
    await named(s, 'void-or-lead rope-test#T2');
  });

  it('a changed project file', async () => {
    const s = await landedWith('rope-test', 1, [setPage('wideawake.yaml', `${projectFile()}protected: [notes.md]\n`)]);
    await named(s, 'settings wideawake.yaml');
  });

  it('Decides handed to the lead', async () => {
    const s = await landedWith('rope-order', 1, [swap(ROPES, `| rope-order | next | ${PRINCIPAL} |`, '| rope-order | next | lead |')]);
    await named(s, 'decides rope-order');
  });
});

// ---- the marks nobody named ----

it('a false answer in another turn, hidden by a made-up line for it, is refused though only the real one is named', async () => {
  const s = await tapped('rope-test', 1);
  const p = await passed(s);
  const real = p.under.find((line) => line.startsWith('Answer-') && line.includes(s.answer.id))!;
  const madeUpId = `${'0'.repeat(25)}9`;
  const madeUp = real.replaceAll(s.answer.id, madeUpId).replaceAll('rope-test.t1', 'rope-order.t1');
  expect(madeUp).toContain('rope-order.t1');
  const falsely = answerIs('rope-order', 1, `${PRINCIPAL}, "yes", ${s.day}`);
  const sha = commit(s.repo, [...p.edits, falsely], `${p.message}\n${madeUp}`, s.day);
  const { code, lines } = await answersLanded({ ...s, sha });
  expect({ code, lines }).toEqual({ code: 1, lines: [expect.stringMatching(new RegExp(`^refused ${madeUpId} \\S`))] });
});

// ---- the same words again ----

it('yes to two questions on one day, landed one after the other: both accepted', async () => {
  const s = await tapped('rope-test', 1);
  const p = await passed(s);
  const first = landPages(s.repo, s.day, p.edits, p.message);
  expect(await answersLanded({ ...s, sha: first })).toEqual(accepted);
  const second = await s.sign('rope-order.t1');
  const q = await passed(s, [second]);
  const sha = landPages(s.repo, s.day, q.edits, q.message);
  expect(await s.typed(['landed', sha, second.id])).toEqual(accepted);
  expect(landedReceipts(s).map((r) => r.id)).toContain(second.id);
});

// ---- the same answer again ----

it('the answer blanked on main after it landed, and the same lines landed again: answered', async () => {
  const s = await tapped('rope-test', 1);
  const p = await passed(s);
  const sha = landPages(s.repo, s.day, p.edits, p.message);
  expect(await answersLanded({ ...s, sha })).toEqual(accepted);
  commit(s.repo, [answerIs('rope-test', 1, '')], 'blank it', s.day);
  // A run does not pick an id that stands on main.
  expect(await answersOf(s)).toEqual(accepted);
  const again = commit(s.repo, p.edits, p.message, s.day);
  expect(await answersLanded({ ...s, sha: again })).toEqual({ code: 1, lines: [`refused ${s.answer.id} answered`], err: '' });
});
