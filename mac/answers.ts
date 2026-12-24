// `wideawake answers` and `wideawake answers landed`: pick up the answers the courier brought, run a case's checks on this
// Mac, print the lines for the ones that pass, and keep the receipts. What is one project's own comes from its case, and
// the texts of FINALITY speak of the marks of such a case. The project's repository is only read, with /usr/bin/git and these verbs: rev-parse, for-each-ref, show-ref,
// rev-list, show, log, cat-file, ls-tree. Nothing read from the spool or the repository is printed except an id, a commit
// or an item's reference that has passed its shape, a reason from RECEIPT_REASONS, and what the case's words and marks
// make, and only after every check has passed. A failing answer's text, an error's message and git's output are never
// printed.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { ANSWER_ID_RE, COMMIT40_RE, RECEIPT_REASONS, RECEIPT_STATES, siteDay } from '../format/contract.js';
import { commitOfMain } from './main-commit.ts';
import { nodeSha256, nodeVerifyDer, nodeVerifyRaw } from './node-crypto.ts';
import type { AnswersCommand, AnswersIO, AnswerWords } from './registry.ts';
import { visibleLine } from './shown.ts';
import { syncDir, writeAtomic } from './spool.ts';

export type { AnswerWords } from './registry.ts';

// ---- what a case gives ----

// What the command itself reads of an answer and of a session; a case's own are wider.
export interface SpoolAnswer { id: string; session: string; item: string; builtFrom: string; day: string }
export interface SpoolSession { id: string }

export interface AnswerRules {
  spoolAnswerOk(a: unknown): a is SpoolAnswer;
  spoolSessionOk(s: unknown): s is SpoolSession;
  sessionMark(s: SpoolSession): string | null;
  answerMark(a: SpoolAnswer, ref: string): string | null;
  parseMark(line: string): { name: 'answer'; answer: SpoolAnswer } | { name: 'session' | 'session-off'; session: SpoolSession } | null;
  landingMarks(passes: { answer: SpoolAnswer; session: SpoolSession }[]): string[] | null;
  certificateReason(session: unknown, ctx: unknown, crypto: unknown, zone: string): Promise<string | null>;
  checkAnswer(input: unknown, crypto: unknown, zone: string): Promise<{ ok: true } | { ok: false; reason: string }>;
}
export interface AnswersCase {
  project: string;
  zone: string;
  prefix: string; // in small letters: ids on a message line that begins so, in any case, count as used
  label: string; // the line above the printed marks
  rules: AnswerRules;
  keys(repo: string, main: string): unknown[];
  entryAt(repo: string, commit: string, item: string): unknown; // null: does not wait there
  entryValid(entry: unknown, item: string): boolean;
  refOf(item: string): string | null;
  // null: the words were read and do not fit, 'barred' and final. 'unread': they cannot be read for now; printed as
  // 'barred', not final.
  wordsFor(repo: string, main: string, answer: SpoolAnswer): AnswerWords | 'unread' | null;
  // Whether there are keys, asked before anything is read; a line stops the run, code 1. `landed` asks it only for a
  // case with `again`: without it `landed` reads no keys and does not ask.
  ready?(input: { repo: string }): Promise<string | null>;
  placeOf?(entry: unknown): string; // differs between the entry as built and as it stands: 'changed'
  // With it, `landed` checks each answer again against what stood just before the commit, and a run names an answer it
  // finds on main that no such check took out of the picked file.
  again?: {
    recorded?(repo: string, commit: string, answer: SpoolAnswer, entry: unknown): boolean; // the record at the commit holds this question and these words
    restsOn?(repo: string, parent: string, commit: string, items: string[]): string[];
  };
}
export type RunInput = { repo: string; spool: string; now: Date; nowGiven: boolean; hostname: string; refuse?: string };
export type LandedInput = { repo: string; spool: string; commit: string; ids: string[] };

// A receipt's row as the run holds it, and as it is handed in.
interface ReceiptRow { answer: string; state: 'picked-up' | 'landed' | 'not-recorded'; commit: string | null; reason: string | null; at: string }
export interface ReceiptIn { id: string; state: ReceiptRow['state']; commit: string | null; reason: string | null }
export type Io = { spool: string; project?: { id: string; repo: string; host: string | null }; out: (s: string) => void; err: (s: string) => void };
type Result = { lines: string[]; code: number };

const CRYPTO = { sha256: nodeSha256, verifyDer: nodeVerifyDer, verifyRaw: nodeVerifyRaw };
// What every git call is told not to run: no replace refs, no lazy fetch, no pager, no signature check, no file-system monitor, no commit-graph.
export const GIT_GLOBALS = ['--no-replace-objects', '--no-lazy-fetch', '--no-pager', '-c', 'log.showSignature=false', '-c', 'core.fsmonitor=false', '-c', 'core.commitGraph=false'];
// The spawn environment: nothing inherited. GIT_DIR names the repository, so no parent folder's repository is found.
export const gitEnv = (repo: string): Record<string, string> => ({
  PATH: '/usr/bin:/bin',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_NO_LAZY_FETCH: '1',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_GRAFT_FILE: '/dev/null',
  GIT_DIR: join(repo, '.git'),
});
const SHA40 = /^[0-9a-f]{40}$/;
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const MAX_FILE = 64 * 1024 * 1024;
const USAGE = 'usage:\n  wideawake answers [--repo <path>] [--now <iso>]\n  wideawake answers landed <commit> <id>…\n  wideawake answers refuse <id> [--repo <path>] [--now <iso>]\n';
const NOW_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

// ---- the host setting ----

// The adapter's settings file holds exactly one line host=<name>; anything else gives null.
export function settingsHost(text: string): string | null {
  const hosts = text.split('\n').filter((l) => l.startsWith('host='));
  if (hosts.length !== 1) return null;
  const v = hosts[0]!.slice('host='.length);
  return HOST_RE.test(v) ? v : null;
}

// ---- the outcome files ----

let lastMs = 0;

function isPlain(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}

// A copy of an object's values when it has exactly these keys, each an own data property; else null.
function dataOf(v: unknown, keys: string[]): Record<string, unknown> | null {
  if (!isPlain(v)) return null;
  const own = Reflect.ownKeys(v);
  if (own.length !== keys.length || !keys.every((k) => own.includes(k))) return null;
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (d === undefined || !('value' in d)) return null;
    out[k] = d.value;
  }
  return out;
}

function receiptOf(r: unknown): ReceiptIn | null {
  const v = dataOf(r, ['id', 'state', 'commit', 'reason']);
  if (v === null) return null;
  const { id: rid, state, commit, reason } = v;
  if (typeof rid !== 'string' || !ANSWER_ID_RE.test(rid)) return null;
  if (typeof state !== 'string' || !(RECEIPT_STATES as readonly string[]).includes(state)) return null;
  if (state === 'picked-up' && commit === null && reason === null) return { id: rid, state: 'picked-up', commit: null, reason: null };
  if (state === 'landed' && typeof commit === 'string' && SHA40.test(commit) && reason === null) return { id: rid, state: 'landed', commit, reason: null };
  if (state === 'not-recorded' && commit === null && typeof reason === 'string' && (RECEIPT_REASONS as readonly string[]).includes(reason)) {
    return { id: rid, state: 'not-recorded', commit: null, reason };
  }
  return null;
}

// Receipts into outcome files of at most 50, named so they sort in the order written. Null, and nothing written,
// if any receipt is not one of the three forms.
export function writeOutcomes(outbox: string, receipts: ReceiptIn[], clock: () => number): string[] | null {
  if (!Array.isArray(receipts)) return null;
  const clean: ReceiptIn[] = [];
  for (const r of receipts) {
    const c = receiptOf(r);
    if (c === null) return null;
    clean.push(c);
  }
  const names: string[] = [];
  for (let i = 0; i < clean.length; i += 50) {
    const given = clock();
    const ms = Math.max(Number.isSafeInteger(given) && given >= 0 ? given : 0, lastMs + 1);
    lastMs = ms;
    const name = `${String(ms).padStart(13, '0')}-${randomBytes(4).toString('hex')}-outcome.json`;
    writeAtomic(join(outbox, name), `${JSON.stringify({ receipts: clean.slice(i, i + 50) })}\n`);
    names.push(name);
  }
  return names;
}

// ---- which refusals are final ----

type Row = { class: 'final' | 'may-change' | 'split'; rule: string };
const row = (c: Row['class'], rule: string): Readonly<Row> => Object.freeze({ class: c, rule });
// A reason to its class and rule. A reason not in it is may-change.
export const FINALITY: Readonly<Record<string, Readonly<Row>>> = Object.freeze({
  'signature': row('split', 'Final only when the held session is present and passes `certificateReason`. A failing held session can be replaced by a later record that passes.'),
  'answer-signature': row('final', "Checked only after the certificate passes, against the answer's own bytes."),
  'session': row('split', "Final when the held session is present and passes `certificateReason` (a mode that disagrees). Also final when main's value for the session id is `''`: with two different lines on main, no record can pass. May-change otherwise. A missing session can be gained when a later answer names it, and a failing held record can be replaced."),
  'retired-key': row('may-change', 'The keys are read again from main each run. A later key for the day passes it, and a file that fails to parse gives `[]`.'),
  'not-waiting': row('may-change', "The entry comes from main's current status. A later commit can restore it."),
  'kind': row('final', 'A function of the fields the rev hashes.'),
  'changed': row('split', 'Final when the entry now is well formed and its rev differs, or the entry at `builtFrom` differs. May-change when the entry now is malformed (`entryNowValid` false).'),
  'not-on-main': row('may-change', 'A later main can carry `builtFrom` on its first-parent line.'),
  'before-display': row('final', "Two fixed days: the day of `builtFrom` and the answer's day."),
  'behind': row('split', 'Final when main has a commit after `builtFrom` (`hasNext`): the bound is its day plus two. May-change otherwise: the landing day stands in, and moves.'),
  'too-old': row('split', 'Final when landing > day + 7. May-change when landing < day.'),
  'outside-session': row('final', "The session's days and the answer's day are fixed."),
  'text': row('final', 'Reached only after the rev matches.'),
  'barred': row('final', 'The same fields, and the barred list is code.'),
  'answered': row('split', "Final only when the id is used on `main` (`idUsedOnMain`) by something other than this answer's own exact line on main's first-parent line (`ownLineCounted` false). The in-run `answered`, where another picked answer passed on the same item and nothing on `main` uses the id, is may-change. A landed answer is never refused."),
  'check-off': row('may-change', '`CHECK_OFF_COUNTS` is a constant in format/contract.js that may be turned on.'),
});

export type Facts = { day: string; landing: string; entryNowValid: boolean; sessionHeldPasses: boolean; sessionLineEmpty: boolean; ownLineCounted: boolean; idUsedOnMain: boolean; hasNext?: boolean };

// The day seven days after a day, or null when it is not a real day.
function plus7(day: string): string | null {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const t = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)) + 7);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
}

// Whether a refusal can never be undone by anything the repository or the spool can hold later, as long as main's
// first-parent line only grows.
export function isFinal(reason: string, facts: Facts): boolean {
  if (!Object.hasOwn(FINALITY, reason)) return false;
  switch (FINALITY[reason]!.class) {
    case 'final':
      return true;
    case 'may-change':
      return false;
    default:
      break;
  }
  switch (reason) {
    case 'signature':
      return facts.sessionHeldPasses === true;
    case 'session':
      return facts.sessionHeldPasses === true || facts.sessionLineEmpty === true;
    case 'changed':
      return facts.entryNowValid === true;
    case 'behind':
      return facts.hasNext === true;
    case 'too-old': {
      const last = plus7(facts.day);
      return last !== null && facts.landing > last;
    }
    case 'answered':
      return facts.idUsedOnMain === true && facts.ownLineCounted === false;
    default:
      return false;
  }
}

// ---- reading files and the repository ----

class Refusal extends Error {}

// The name is what the Mac side knows a shallow clone by, whichever adapter found it.
export class Shallow extends Error {
  override name = 'ShallowRepository';
}
// What is printed when the repository cannot be read: a shallow clone alone says what to do.
const unreadable = (e: unknown): string => (e instanceof Shallow ? 'cannot read the repository: it is shallow, run git fetch --unshallow' : 'cannot read the repository');

// The whole text of a regular file, null when it is absent. A link, another kind of file (a FIFO is opened without
// blocking and then refused by fstat), a file too large to read, or any other trouble opening it is a refusal.
// The link is never followed.
function readRegular(path: string): string | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Refusal();
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_FILE) throw new Refusal();
    return readFileSync(fd, 'utf8');
  } catch (e) {
    throw e instanceof Refusal ? e : new Refusal();
  } finally {
    closeSync(fd);
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Refusal();
  }
}

// The repository's own .git folder must be a real folder, so no other repository is ever read.
export function git(repo: string, args: string[]): string {
  if (repo === '' || !isAbsolute(repo) || !lstatSync(join(repo, '.git')).isDirectory()) throw new Error('repository');
  return execFileSync('/usr/bin/git', [...GIT_GLOBALS, ...args], {
    // / is never a folder inside a work tree, so core.worktree bends no path there; another fixed folder would not do.
    cwd: '/',
    env: gitEnv(repo),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    timeout: 120_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// A file of a commit, decided only by git's positive statements from calls that succeeded: `ls-tree` printing nothing means the
// path is absent (null); a printed regular-file blob is then read by its object id. Exit 128, any other failure, a signal or a timeout throws,
// and so does a listing that is not the one line asked for. An absent file is never inferred from a failed call.
export function fileAt(repo: string, commit: string, path: string): string | null {
  const id = blobAt(repo, commit, path);
  return id === null ? null : git(repo, ['cat-file', 'blob', id]);
}
export function blobAt(repo: string, commit: string, path: string): string | null {
  if (!SHA40.test(commit)) throw new Error('commit');
  const listed = git(repo, ['ls-tree', '--full-tree', commit, '--', path]);
  if (listed === '') return null;
  const m = /^(\d{6}) (blob|tree|commit) ([0-9a-f]{40})\t(.+)\n$/.exec(listed);
  if (m === null || m[4] !== path) throw new Error('ls-tree');
  // Exactly one regular-file blob line (mode 100644 or 100755) is read. A link (120000), a tree (040000), a submodule (160000) or
  // any other single line is git's positive statement that the path is not a file: it stops the run, it is never read as absent.
  if (m[1] !== '100644' && m[1] !== '100755') throw new Error('ls-tree');
  if (m[2] !== 'blob') throw new Error('ls-tree');
  return m[3]!;
}

// main's commit, by the one rule for it, in a clone that is whole: a shallow one hides older commits.
export function mainOf(repo: string): string {
  if (git(repo, ['rev-parse', '--is-shallow-repository']).trim() !== 'false') throw new Shallow();
  return commitOfMain((args) => git(repo, args));
}

// The commits of main's first-parent line, and each one's first parent.
function firstParentLine(repo: string, main: string): { line: Set<string>; childOf: Map<string, string> } {
  const line = new Set<string>();
  const childOf = new Map<string, string>();
  for (const l of git(repo, ['rev-list', '--first-parent', '--parents', main]).split('\n')) {
    if (l === '') continue;
    const [sha, parent] = l.split(' ');
    if (sha === undefined || !SHA40.test(sha) || (parent !== undefined && !SHA40.test(parent))) throw new Error('rev-list');
    line.add(sha);
    if (parent !== undefined) childOf.set(parent, sha);
  }
  return { line, childOf };
}

// Every line of every message reachable from main (merged side branches too), and the sets for the two checks on ids: an answer's id that was used before, and a session that main knows by another line.
export function messageSets(repo: string, main: string, of: { prefix: string; rules: Pick<AnswerRules, 'parseMark'> }) {
  const usedIds = new Set<string>();
  const sessionsOnMain = new Map<string, string>();
  const prefix = of.prefix.toLowerCase();
  for (const message of git(repo, ['log', '--encoding=UTF-8', '--no-notes', '--no-ext-diff', '--no-textconv', '--format=%B%x00', main]).split('\0')) {
    for (const l of message.split('\n')) {
      // The wide set, for an id that was used before: any id-shaped word on any line that starts with the case's prefix, in any case.
      if (l.toLowerCase().startsWith(prefix)) for (const w of l.split(/[^0-9A-Za-z]+/)) if (ANSWER_ID_RE.test(w)) usedIds.add(w);
      const t = of.rules.parseMark(l);
      if (t === null) continue;
      if (t.name === 'answer') usedIds.add(t.answer.id);
      else {
        const had = sessionsOnMain.get(t.session.id);
        sessionsOnMain.set(t.session.id, had === undefined || had === l ? l : '');
      }
    }
  }
  return { usedIds, sessionsOnMain };
}

// The lines on main's first-parent line, the one definition that also decides whether a commit counts:
// the answer marks and the session marks, each as its exact text. Cleanup deletes only what is in here.
function countedLines(repo: string, main: string, rules: AnswerRules): { answers: Set<string>; answerIds: Set<string>; sessions: Set<string> } {
  const answers = new Set<string>();
  const answerIds = new Set<string>();
  const sessions = new Set<string>();
  for (const message of git(repo, ['log', '--first-parent', '--encoding=UTF-8', '--no-notes', '--no-ext-diff', '--no-textconv', '--format=%B%x00', main]).split('\0')) {
    for (const l of message.split('\n')) {
      const t = rules.parseMark(l);
      if (t === null) continue;
      (t.name === 'answer' ? answers : sessions).add(l);
      if (t.name === 'answer') answerIds.add(t.answer.id);
    }
  }
  return { answers, answerIds, sessions };
}

// The answer marks of each commit on main's first-parent line, newest first, parsed by the same parser as countedLines.
// A failed git call throws. An answer typed in the lead's session has no signed mark, so the parser does not see it.
function answerLinesByCommit(repo: string, main: string, rules: AnswerRules): { sha: string; answers: { id: string; item: string; line: string }[] }[] {
  const out: { sha: string; answers: { id: string; item: string; line: string }[] }[] = [];
  for (const record of git(repo, ['log', '--first-parent', '--encoding=UTF-8', '--no-notes', '--no-ext-diff', '--no-textconv', '--format=%H%n%B%x00', main]).split('\0')) {
    const lines = record.replace(/^\n/, '').split('\n');
    const sha = lines.shift() ?? '';
    if (sha === '') continue;
    if (!SHA40.test(sha)) throw new Error('log');
    const answers: { id: string; item: string; line: string }[] = [];
    for (const l of lines) {
      const t = rules.parseMark(l);
      if (t !== null && t.name === 'answer') answers.push({ id: t.answer.id, item: t.answer.item, line: l });
    }
    out.push({ sha, answers });
  }
  return out;
}

// ---- the picked file and the spool body ----

type Picked = { answers: Map<string, SpoolAnswer>; sessions: Map<string, SpoolSession> };

function loadPicked(spool: string, rules: AnswerRules): Picked {
  const text = readRegular(join(spool, 'answers-picked.json'));
  const picked: Picked = { answers: new Map(), sessions: new Map() };
  if (text === null) return picked;
  const v = dataOf(parseJson(text), ['answers', 'sessions']);
  if (v === null || !isPlain(v['answers']) || !isPlain(v['sessions'])) throw new Refusal();
  for (const [k, a] of Object.entries(v['answers'])) {
    if (!rules.spoolAnswerOk(a) || a.id !== k || !idShaped(a.id)) throw new Refusal();
    picked.answers.set(k, a);
  }
  for (const [k, s] of Object.entries(v['sessions'])) {
    if (!rules.spoolSessionOk(s) || s.id !== k) throw new Refusal();
    picked.sessions.set(k, s);
  }
  return picked;
}

function loadBody(spool: string): { answers: unknown[]; sessions: unknown[] } | null {
  const text = readRegular(join(spool, 'answers.json'));
  if (text === null) return null;
  const v = dataOf(parseJson(text), ['answers', 'sessions']);
  if (v === null || !Array.isArray(v['answers']) || !Array.isArray(v['sessions'])) throw new Refusal();
  return { answers: v['answers'], sessions: v['sessions'] };
}

function writePicked(spool: string, p: Picked): void {
  writeAtomic(join(spool, 'answers-picked.json'), `${JSON.stringify({ answers: Object.fromEntries(p.answers), sessions: Object.fromEntries(p.sessions) })}\n`);
}

// The outbox must be a real folder, or absent. A link there is refused, and nothing is written through it.
function outboxOk(spool: string): boolean {
  try {
    const st = lstatSync(join(spool, 'outbox'));
    return st.isDirectory() && !st.isSymbolicLink();
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

// The owed-receipts marker: spool/answers-owed.json, exactly { "owed": [<answer id>, ...] }, one or more distinct ids.
// It is written before the picked file and removed after the picked-up receipts, so a run that stops between them
// is finished by the next one. A listed id counts only if the picked file holds it.
const OWED = 'answers-owed.json';
function loadOwed(spool: string): string[] | null {
  const text = readRegular(join(spool, OWED));
  if (text === null) return null;
  const v = dataOf(parseJson(text), ['owed']);
  const list = v === null ? null : v['owed'];
  if (!Array.isArray(list) || list.length === 0 || !list.every((x) => typeof x === 'string' && ANSWER_ID_RE.test(x)) || new Set(list).size !== list.length) throw new Refusal();
  return list as string[];
}

const sameRecord = (a: object, b: object): boolean => {
  const key = (o: object) => JSON.stringify(Object.entries(o).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)));
  return key(a) === key(b);
};

// The refusals that are out, spool/answers-refused.json: { <answer id>: <reason> }, each id of ANSWER_ID_RE's shape, each
// reason one of RECEIPT_REASONS. An id in it is never refused again.
// An id in the record is dead: it is never checked and never passes. So a planted id kills that answer and lets nothing through.
const REFUSED = 'answers-refused.json';
// The owed-refusals marker, its own file: spool/answers-refusing.json, exactly { "refusing": { <id>: <reason>, ... } },
// one or more ids. It is written before answers-refused.json and removed after the refusal receipts, so a run that
// stops between them is finished by the next one.
const REFUSING = 'answers-refusing.json';

class SyncFailure extends Error {}

// Every sync runs before the next step begins; one that fails stops the run there.
function durable(dir: string): void {
  try {
    syncDir(dir);
  } catch {
    throw new SyncFailure();
  }
}

function reasonMap(v: unknown): Map<string, string> {
  if (!isPlain(v)) throw new Refusal();
  const out = new Map<string, string>();
  for (const k of Reflect.ownKeys(v)) {
    const d = typeof k === 'string' ? Object.getOwnPropertyDescriptor(v, k) : undefined;
    if (typeof k !== 'string' || d === undefined || !('value' in d) || !ANSWER_ID_RE.test(k) || typeof d.value !== 'string' || !(RECEIPT_REASONS as readonly string[]).includes(d.value)) throw new Refusal();
    out.set(k, d.value);
  }
  return out;
}

function loadRefused(spool: string): Map<string, string> {
  const text = readRegular(join(spool, REFUSED));
  return text === null ? new Map() : reasonMap(parseJson(text));
}

function loadRefusing(spool: string): Map<string, string> | null {
  const text = readRegular(join(spool, REFUSING));
  if (text === null) return null;
  const v = dataOf(parseJson(text), ['refusing']);
  if (v === null) throw new Refusal();
  const m = reasonMap(v['refusing']);
  if (m.size === 0) throw new Refusal();
  return m;
}

function writeRefused(spool: string, refused: Map<string, string>): void {
  writeAtomic(join(spool, REFUSED), `${JSON.stringify(Object.fromEntries(refused))}\n`);
  durable(spool);
}

// The outbox folder, made when it is missing; a new folder's own entry in the spool is made durable before any receipt goes into it.
function ensureOutbox(spool: string): string {
  const outbox = join(spool, 'outbox');
  if (!existsOutbox(outbox)) {
    mkdirSync(outbox, { recursive: true });
    durable(spool);
  }
  return outbox;
}
function existsOutbox(outbox: string): boolean {
  try {
    lstatSync(outbox);
    return true;
  } catch {
    return false;
  }
}

// The refusals owed, in this order: the marker lists them, answers-refused.json gains them, the receipts go out,
// the marker is taken away. A crash at any step is finished by the next run: a marker id the record holds is sent from the
// record, one it lacks has sent nothing and is dropped. The one duplicate is a crash after the receipts and before the marker
// is gone, which the store takes as a no-op.
function sendRefusals(spool: string, due: Map<string, string>, refused: Map<string, string>, fromMarker: boolean): void {
  if (!fromMarker) {
    writeAtomic(join(spool, REFUSING), `${JSON.stringify({ refusing: Object.fromEntries(due) })}\n`);
    durable(spool);
  }
  for (const [rid, reason] of due) refused.set(rid, reason);
  writeRefused(spool, refused);
  const outbox = ensureOutbox(spool);
  if (writeOutcomes(outbox, [...due].map(([rid, reason]) => ({ id: rid, state: 'not-recorded' as const, commit: null, reason })), Date.now) === null) throw new Error('outcomes');
  durable(outbox);
  unlinkSync(join(spool, REFUSING));
}

// ---- the checks of one answer, for a run and for a landing ----

// The day of a commit in the case's zone.
function dayOf(repo: string, sha: string, zone: string): string {
  const t = git(repo, ['show', '-s', '--no-ext-diff', '--no-textconv', '--encoding=UTF-8', '--format=%ct', sha]).trim();
  if (!/^\d{1,12}$/.test(t)) throw new Error('time');
  return siteDay(Number(t) * 1000, zone);
}

// The state of main an answer is held against: `main`, its first-parent line, what its messages hold, and the day of
// the landing.
type Against = ReturnType<typeof firstParentLine> &
  ReturnType<typeof messageSets> & {
    repo: string;
    main: string;
    hostname: string;
    keys: unknown[];
    commitLines: ReturnType<typeof answerLinesByCommit>;
    landing: string;
  };

// `failed` is null when the answer passes; else the reason, and whether it is that an answer already stands on main.
// `entry` is the entry at `main`, as it was read for the check.
type Checked = { entry: unknown; failed: { reason: string; stands: boolean } | null };

// Whether another answer to the item already stands on main. Asked only when builtFrom is on main's first-parent line; an
// answer whose builtFrom is off that line is refused not-on-main (may-change) before this. The first answer stands: a
// counted answer line for this item, another id, in a commit after builtFrom. Final.
function answeredSince(at: Against, a: SpoolAnswer): boolean {
  const from = at.commitLines.findIndex((c) => c.sha === a.builtFrom);
  return from >= 0 && at.commitLines.slice(0, from).some((c) => c.answers.some((x) => x.item === a.item && x.id !== a.id));
}

async function checked(of: AnswersCase, at: Against, a: SpoolAnswer, session: SpoolSession): Promise<Checked> {
  const { repo } = at;
  const onMain = at.line.has(a.builtFrom);
  const next = at.childOf.get(a.builtFrom);
  const entryNow = of.entryAt(repo, at.main, a.item);
  const entryBuilt = onMain ? of.entryAt(repo, a.builtFrom, a.item) : null;
  const r = await of.rules.checkAnswer(
    {
      answer: a,
      session,
      project: of.project,
      hostname: at.hostname,
      keys: at.keys,
      entryNow,
      entryAt: entryBuilt,
      onMain,
      days: { built: onMain ? dayOf(repo, a.builtFrom, of.zone) : at.landing, next: onMain && next !== undefined ? dayOf(repo, next, of.zone) : null, landing: at.landing },
      usedIds: at.usedIds,
      sessionsOnMain: at.sessionsOnMain,
    },
    CRYPTO,
    of.zone,
  );
  const fails = (reason: string, stands = false): Checked => ({ entry: entryNow, failed: { reason, stands } });
  // Asked of a late answer too, before it is told to answer again.
  if (!r.ok) return r.reason === 'behind' && answeredSince(at, a) ? fails('answered', true) : fails(r.reason);
  if (of.placeOf !== undefined && entryNow != null && entryBuilt != null && of.placeOf(entryNow) !== of.placeOf(entryBuilt)) return fails('changed');
  if (answeredSince(at, a)) return fails('answered', true);
  return { entry: entryNow, failed: null };
}

const isReceiptReason = (reason: string): boolean => (RECEIPT_REASONS as readonly string[]).includes(reason);
const idShaped = (id: unknown): boolean => typeof id === 'string' && ANSWER_ID_RE.test(id);

// The line that stops a run before anything, when the case says there are no keys.
async function notReady(of: AnswersCase, repo: string): Promise<Result | null> {
  if (of.ready === undefined) return null;
  const line = await of.ready({ repo });
  return line === null ? null : { lines: [line], code: 1 };
}

// ---- wideawake answers ----

async function run(of: AnswersCase, o: RunInput): Promise<Result> {
  const stopped = await notReady(of, o.repo);
  if (stopped !== null) return stopped;
  const lines: string[] = [];
  if (!Number.isFinite(o.now.getTime())) return { lines: ['refused --now'], code: 2 };
  if (o.refuse !== undefined && o.nowGiven) return { lines: ['refused: refuse does not run with --now, a chosen time must not refuse for real'], code: 2 };
  const landing = siteDay(o.now.getTime(), of.zone);
  if (o.nowGiven) lines.push(`landing day ${landing} from --now`);

  // 1: the run's own lock.
  return underLock(o.spool, lines, () => locked(of, o, landing, lines, o.refuse ?? null));
}

// One at a time, for everything that writes the picked file. A lock left behind by a crash is removed by hand. `go` gives
// the code; its lines are in `lines`.
async function underLock(spool: string, lines: string[], go: () => Promise<number>): Promise<Result> {
  const lock = join(spool, 'answers.lock');
  try {
    mkdirSync(lock);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    lines.push('another wideawake answers run holds the lock; a lock left by a crash is removed by hand by the lead');
    return { lines, code: 1 };
  }
  try {
    try {
      return { lines, code: await go() };
    } catch (e) {
      if (!(e instanceof SyncFailure)) throw e;
      lines.push('could not make the writes durable');
      return { lines, code: 1 };
    }
  } finally {
    try {
      rmdirSync(lock);
    } catch {
      // The lock is gone already; nothing more to do.
    }
  }
}

async function locked(of: AnswersCase, o: RunInput, landing: string, lines: string[], refuseId: string | null): Promise<number> {
  const { rules } = of;
  const fixed = (line: string): number => {
    lines.push(line);
    return 2;
  };
  // 2 and 3: the picked file, then the spool body. Nothing is written before step 5.
  let picked: Picked;
  try {
    picked = loadPicked(o.spool, rules);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    lines.push('refused answers-picked.json');
    return 1;
  }
  let refused: Map<string, string>;
  try {
    refused = loadRefused(o.spool);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    lines.push(`refused ${REFUSED}`);
    return 1;
  }
  // A marker left by a run that stopped: send the picked-up receipts it owes, for the ids the picked file holds.
  try {
    const owed = loadOwed(o.spool);
    if (owed !== null) {
      if (!outboxOk(o.spool)) {
        lines.push('refused outbox');
        return 1;
      }
      const due = owed.filter((rid) => picked.answers.has(rid));
      if (due.length > 0) {
        const box = ensureOutbox(o.spool);
        if (writeOutcomes(box, due.map((rid) => ({ id: rid, state: 'picked-up', commit: null, reason: null })), Date.now) === null) throw new Error('outcomes');
        durable(box);
      }
      unlinkSync(join(o.spool, OWED));
    }
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    lines.push(`refused ${OWED}`);
    return 1;
  }
  // The owed refusals of a run that stopped are read now and finished after the repository is read, for an answer that is on main by then is not refused.
  let refusing: Map<string, string> | null;
  try {
    refusing = loadRefusing(o.spool);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    lines.push(`refused ${REFUSING}`);
    return 1;
  }
  if (refuseId !== null) {
    if (!picked.answers.has(refuseId)) return fixed('refused: that answer is not in the picked file');
    if (refused.has(refuseId)) return fixed('refused: that answer is already refused');
  }
  let body: { answers: unknown[]; sessions: unknown[] } | null;
  try {
    body = refuseId === null ? loadBody(o.spool) : null;
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    lines.push('refused answers.json');
    return 1;
  }
  const bodySessions: { j: number; session: SpoolSession }[] = [];
  const bodyAnswers: SpoolAnswer[] = [];
  if (body !== null) {
    body.sessions.forEach((s, j) => {
      if (rules.spoolSessionOk(s)) bodySessions.push({ j, session: s });
      else lines.push(`skipped sessions[${j}]`);
    });
    body.answers.forEach((a, i) => {
      if (!rules.spoolAnswerOk(a) || !idShaped(a.id)) lines.push(`skipped answers[${i}]`);
      else if (!bodySessions.some((x) => x.session.id === a.session) && !picked.sessions.has(a.session)) lines.push(`skipped answers[${i}] session`);
      else bodyAnswers.push(a);
    });
  }
  // A refusing marker is finished even with nothing picked and no body: the repository is read first, and what has landed is taken out of it.
  if (bodyAnswers.length === 0 && picked.answers.size === 0 && picked.sessions.size === 0 && refusing === null) return 0;

  // 4: the project's repository at refs/heads/main, read only.
  let main: string;
  let fp: ReturnType<typeof firstParentLine>;
  let sets: ReturnType<typeof messageSets>;
  let counted: ReturnType<typeof countedLines>;
  let keys: unknown[];
  let commitLines: ReturnType<typeof answerLinesByCommit>;
  try {
    main = mainOf(o.repo);
    fp = firstParentLine(o.repo, main);
    sets = messageSets(o.repo, main, of);
    counted = countedLines(o.repo, main, rules);
    keys = of.keys(o.repo, main);
    commitLines = answerLinesByCommit(o.repo, main, rules);
  } catch (e) {
    lines.push(unreadable(e));
    return 1;
  }
  const project = of.project;
  const ctx = { project, hostname: o.hostname, keys, sessionsOnMain: sets.sessionsOnMain };

  // 5: pickup, in memory. Nothing is written until every check has run (see the end).
  if (!outboxOk(o.spool)) {
    lines.push('refused outbox');
    return 1;
  }
  const answers = new Map(picked.answers);
  const sessions = new Map(picked.sessions);
  const added: string[] = [];
  const same = new Set<number>();
  for (const a of bodyAnswers) {
    if (answers.has(a.id)) continue;
    // An answer whose id is on a counted answer line of main (its own line or one with other bytes) has landed, and is not picked up again.
    if (counted.answerIds.has(a.id)) continue;
    const own = of.refOf(a.item);
    const ownLine = own === null ? null : rules.answerMark(a, own);
    if (ownLine !== null && counted.answers.has(ownLine)) continue;
    answers.set(a.id, a);
    added.push(a.id);
    for (const { j, session } of bodySessions) {
      if (session.id !== a.session) continue;
      const held = sessions.get(session.id);
      if (held === undefined) {
        sessions.set(session.id, session);
        continue;
      }
      if (sameRecord(held, session)) continue;
      const heldFails = (await rules.certificateReason(held, ctx, CRYPTO, of.zone)) !== null;
      const newFails = (await rules.certificateReason(session, ctx, CRYPTO, of.zone)) !== null;
      if (heldFails && !newFails) sessions.set(session.id, session);
      else if (!same.has(j)) {
        same.add(j);
        lines.push(`skipped sessions[${j}] same id`);
      }
    }
  }
  const ownCounted = (a: SpoolAnswer): boolean => {
    const ref = of.refOf(a.item);
    const line = ref === null ? null : rules.answerMark(a, ref);
    return line !== null && counted.answers.has(line);
  };
  if (refuseId !== null && (counted.answerIds.has(refuseId) || ownCounted(answers.get(refuseId)!))) return fixed('refused: that answer has landed');
  // 6: cleanup. An answer leaves only when main carries its own mark, byte for byte.
  let dirty = false;
  for (const [rid, a] of answers) {
    const ref = of.refOf(a.item);
    const line = ref === null ? null : rules.answerMark(a, ref);
    if (line !== null && counted.answers.has(line)) {
      answers.delete(rid);
      dirty = true;
      // A landing that was checked and accepted has taken its answer out already, so this one was skipped or refused.
      // The commit is the first on the line that carries the mark.
      if (of.again === undefined) continue;
      // The record is as the run found it. After a stop, whether its refusal went out is not known here.
      const reason = refused.get(rid);
      const told = reason === undefined ? '' : `: main holds it, and the phone may show it as not recorded (${reason})`;
      lines.push(`not confirmed ${rid} ${commitLines.findLast((c) => c.answers.some((x) => x.line === line))!.sha}${told}`);
    }
  }
  // A session leaves only when no remaining answer names it and its own exact line is on the first-parent line.
  const named = new Set([...answers.values()].map((a) => a.session));
  for (const [sid, sess] of [...sessions]) {
    const line = rules.sessionMark(sess);
    if (!named.has(sid) && line !== null && counted.sessions.has(line)) {
      sessions.delete(sid);
      dirty = true;
    }
  }

  // 7: the checks, in the picked file's order.
  const at: Against = { ...fp, ...sets, repo: o.repo, main, hostname: o.hostname, keys, commitLines, landing };
  const results: { id: string; pass: { answer: SpoolAnswer; session: SpoolSession; ref: string; words: AnswerWords } | null; reason: string; final: boolean }[] = [];
  const passedItems = new Set<string>();
  for (const a of answers.values()) {
    // An id in the refused record is dead. It is not checked, never passes and never takes its item; it prints with its recorded reason.
    const dead = refused.get(a.id);
    if (dead !== undefined) {
      results.push({ id: a.id, pass: null, reason: dead, final: false });
      continue;
    }
    const session = sessions.get(a.session);
    let reason: string | null = null;
    let forceFinal = false;
    let notFinal = false;
    let pass: { answer: SpoolAnswer; session: SpoolSession; ref: string; words: AnswerWords } | null = null;
    if (session === undefined) reason = 'session';
    else {
      const { failed } = await checked(of, at, a, session);
      if (failed !== null) {
        reason = failed.reason;
        forceFinal = failed.stands;
      } else if (passedItems.has(a.item)) reason = 'answered';
      else {
        const ref = of.refOf(a.item);
        const words = ref === null ? null : of.wordsFor(o.repo, main, a);
        if (ref === null) reason = 'not-waiting';
        else if (words === null) reason = 'barred';
        else if (words === 'unread') {
          reason = 'barred';
          notFinal = true;
        } else {
          passedItems.add(a.item);
          pass = { answer: a, session, ref, words };
        }
      }
    }
    // A reason that is no receipt reason says nothing that holds for good.
    if (pass === null && !isReceiptReason(reason ?? '')) {
      reason = 'signature';
      notFinal = true;
    }
    let final = false;
    if (pass === null && forceFinal) final = !o.nowGiven;
    else if (pass === null && !notFinal) {
      const sensitive = reason === 'signature' || reason === 'session';
      final = !o.nowGiven && isFinal(reason ?? '', {
        day: a.day,
        landing,
        entryNowValid: of.entryValid(of.entryAt(o.repo, main, a.item), a.item),
        sessionHeldPasses: sensitive && session !== undefined && (await rules.certificateReason(session, ctx, CRYPTO, of.zone)) === null,
        sessionLineEmpty: sets.sessionsOnMain.get(a.session) === '',
        ownLineCounted: ownCounted(a),
        idUsedOnMain: sets.usedIds.has(a.id),
        hasNext: fp.childOf.has(a.builtFrom),
      });
    }
    results.push({ id: a.id, pass, reason: reason ?? '', final });
  }
  // `behind` asks the person to answer again, so it is not said while another answer to the same item passes. When that
  // one has landed, the late one is `not-waiting`, or `answered` where the entry still stands.
  for (const r of results) if (r.reason === 'behind' && passedItems.has(answers.get(r.id)?.item ?? '')) r.final = false;
  // Main is the truth. An id that is the parsed answer id of a counted answer line on main's first-parent line has
  // landed: nothing not-recorded is ever sent for it, and it leaves the marker and the record. A run with --now touches neither.
  // With `again` the record stays unless it says too-old: main holds the id, but a second asking must not find the refusal gone.
  const landedId = (rid: string): boolean => counted.answerIds.has(rid);
  let recordDirty = false;
  if (!o.nowGiven) {
    for (const [rid, reason] of [...refused]) {
      if (landedId(rid) && (of.again === undefined || reason === 'too-old')) {
        refused.delete(rid);
        recordDirty = true;
      }
    }
    // The refusals a run that stopped left owed. The record is written before any receipt, so an id the marker lists that the
    // record lacks has sent nothing: it is dropped, and its answer is treated as if the marker had never named it. An id the
    // record holds has its not-recorded sent once, with the recorded reason, whether or not its answer is seen in this run.
    if (refusing !== null) {
      const due = new Map<string, string>();
      for (const rid of refusing.keys()) {
        const reason = refused.get(rid);
        if (reason !== undefined && !landedId(rid)) due.set(rid, reason);
      }
      if (due.size > 0) {
        sendRefusals(o.spool, due, refused, true);
        recordDirty = false;
      } else {
        if (recordDirty) {
          writeRefused(o.spool, refused);
          recordDirty = false;
        }
        unlinkSync(join(o.spool, REFUSING));
      }
    }
    if (recordDirty) {
      writeRefused(o.spool, refused);
      recordDirty = false;
    }
  }
  // The refusals due now: every final failure whose id is not in the record yet. The marker goes first, then the record,
  // then the receipts, and last the marker goes. Only a refusal that is final is ever sent.
  const sendDue = (): void => {
    const owe = results.filter((r) => r.pass === null && r.final && !refused.has(r.id) && !landedId(r.id));
    if (owe.length > 0) sendRefusals(o.spool, new Map(owe.map((r) => [r.id, r.reason])), refused, false);
  };
  if (refuseId !== null) {
    const r = results.find((x) => x.id === refuseId);
    if (r === undefined) return fixed('refused: that answer is not in the picked file');
    if (r.pass !== null) return fixed('refused: that answer passes its check now');
    sendRefusals(o.spool, new Map([[r.id, r.reason]]), refused, false);
    lines.push(`not-recorded ${r.id} ${r.reason}`);
    return 0;
  }

  // 8: the lines. A failing answer's text is never printed.
  const passes = results.flatMap((r) => (r.pass === null ? [] : [{ answer: r.pass.answer, session: r.pass.session }]));
  const block = passes.length === 0 ? [] : rules.landingMarks(passes);
  // The words are one line each, and no line above the marks may be read as a mark, or begin with the prefix, since its
  // ids would count as used, or end in a space or a tab, which git takes off a message.
  const broken = (l: string): boolean => /[\n\r]/.test(l);
  const marked = (l: string): boolean => l.toLowerCase().startsWith(of.prefix.toLowerCase()) || rules.parseMark(l) !== null;
  if (block === null || results.some((r) => r.pass !== null && (broken(r.pass.words.answer) || r.pass.words.before.some((l) => broken(l) || marked(l) || /[ \t]$/.test(l))))) {
    lines.push('refused the landing lines');
    return 1;
  }
  for (const r of results) {
    if (r.pass !== null) lines.push(`pass ${r.id} ${r.pass.ref}`, `  Answer: ${r.pass.words.answer}`);
    else lines.push(`not-recorded ${r.id} ${r.reason}`);
  }
  if (passes.length > 0) lines.push(of.label, ...results.flatMap((r) => (r.pass === null ? [] : r.pass.words.before)), ...block);

  // 9: the writes, in the order that loses nothing if the run stops between any two:
  //   (a) the refusals an earlier run left owed, and then the refusals due now (a refusal of an answer picked in this run
  //       too): marker first, then answers-refused.json, then the receipts, then the marker goes;
  //   (b) the owed-receipts marker, then the picked file, so a signature is never off this Mac before it is held here;
  //   (c) only then the picked-up receipts, which let the Worker stop serving the answers, and last the marker is removed.
  // Each folder is synced before the next step begins. Only a refusal that is final is ever sent, and none under --now.
  sendDue();
  const outbox = join(o.spool, 'outbox');
  if (added.length > 0) {
    writeAtomic(join(o.spool, OWED), `${JSON.stringify({ owed: added })}\n`);
    durable(o.spool);
  }
  if (added.length > 0 || dirty) {
    writePicked(o.spool, { answers, sessions });
    durable(o.spool);
  }
  if (added.length > 0) {
    ensureOutbox(o.spool);
    if (writeOutcomes(outbox, added.map((rid) => ({ id: rid, state: 'picked-up', commit: null, reason: null })), Date.now) === null) throw new Error('outcomes');
    durable(outbox);
    unlinkSync(join(o.spool, OWED));
  }
  return 0;
}

// ---- wideawake answers landed ----

const landedShapes = (o: LandedInput): boolean => COMMIT40_RE.test(o.commit) && o.ids.length > 0 && o.ids.every((x) => ANSWER_ID_RE.test(x));
const messageOf = (repo: string, commit: string): string => git(repo, ['log', '-1', '--encoding=UTF-8', '--no-notes', '--no-ext-diff', '--no-textconv', '--format=%B', commit]);

// The landed receipts, the one thing `landed` writes.
function sendLanded(o: LandedInput, ids: string[], lines: string[], code: number): Result {
  if (ids.length > 0) {
    if (!outboxOk(o.spool)) {
      lines.push('refused outbox');
      return { lines, code: 1 };
    }
    const outbox = join(o.spool, 'outbox');
    mkdirSync(outbox, { recursive: true });
    if (writeOutcomes(outbox, ids.map((rid) => ({ id: rid, state: 'landed', commit: o.commit, reason: null })), Date.now) === null) throw new Error('outcomes');
  }
  return { lines, code };
}

function landed(of: AnswersCase, o: LandedInput): Result {
  const lines: string[] = [];
  if (!landedShapes(o)) return { lines, code: 2 };
  let message: string;
  try {
    const main = mainOf(o.repo);
    if (!lineOf(o.repo, main).has(o.commit)) {
      lines.push(`refused ${o.commit}`);
      return { lines, code: 1 };
    }
    message = messageOf(o.repo, o.commit);
  } catch (e) {
    lines.push(unreadable(e));
    return { lines, code: 1 };
  }
  const carried = new Set<string>();
  for (const l of message.split('\n')) {
    const t = of.rules.parseMark(l);
    if (t !== null && t.name === 'answer') carried.add(t.answer.id);
  }
  const found: string[] = [];
  let code = 0;
  for (const rid of new Set(o.ids)) {
    if (carried.has(rid)) found.push(rid);
    else {
      lines.push(`refused ${rid}`);
      code = 1;
    }
  }
  return sendLanded(o, found, lines, code);
}

// `landed` for a case with `again`: the answers and sessions are read from the commit's own message and checked against
// its first parent, as on the commit's own day.
async function landedAgain(of: AnswersCase, o: LandedInput & { hostname: string }): Promise<Result> {
  const stopped = await notReady(of, o.repo);
  if (stopped !== null) return stopped;
  const lines: string[] = [];
  if (!landedShapes(o)) return { lines, code: 2 };
  return underLock(o.spool, lines, () => lockedLanding(of, o, lines));
}

async function lockedLanding(of: AnswersCase, o: LandedInput & { hostname: string }, lines: string[]): Promise<number> {
  let picked: Picked;
  try {
    picked = loadPicked(o.spool, of.rules);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    lines.push('refused answers-picked.json');
    return 1;
  }
  let refused: Map<string, string>;
  try {
    refused = loadRefused(o.spool);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    lines.push(`refused ${REFUSED}`);
    return 1;
  }
  const ids = [...new Set(o.ids)];
  let message: string;
  let at: Against;
  try {
    const main = mainOf(o.repo);
    if (!lineOf(o.repo, main).has(o.commit)) {
      lines.push(`refused ${o.commit}`);
      return 1;
    }
    const parent = git(o.repo, ['rev-list', '--parents', '-n', '1', o.commit]).trim().split(' ')[1];
    // With nothing before it there is no main to hold an answer against.
    if (parent === undefined) {
      lines.push(...ids.map((rid) => `refused ${rid} not-on-main`));
      return 1;
    }
    message = messageOf(o.repo, o.commit);
    at = {
      ...firstParentLine(o.repo, parent),
      ...messageSets(o.repo, parent, of),
      repo: o.repo,
      main: parent,
      hostname: o.hostname,
      keys: of.keys(o.repo, parent),
      commitLines: answerLinesByCommit(o.repo, parent, of.rules),
      landing: dayOf(o.repo, o.commit, of.zone),
    };
  } catch (e) {
    lines.push(unreadable(e));
    return 1;
  }
  const messageLines = new Set(message.split('\n'));
  const answers: SpoolAnswer[] = [];
  // Null: the message holds two different lines for one session id, so neither is taken.
  const sessions = new Map<string, { line: string; session: SpoolSession } | null>();
  for (const l of message.split('\n')) {
    const t = of.rules.parseMark(l);
    if (t === null) continue;
    if (t.name === 'answer') answers.push(t.answer);
    else {
      const had = sessions.get(t.session.id);
      sessions.set(t.session.id, had === undefined || had?.line === l ? { line: l, session: t.session } : null);
    }
  }
  // The session of the message, else the one line the history before it holds for that id.
  const sessionOf = (id: string): SpoolSession | null => {
    const own = sessions.get(id);
    if (own !== undefined) return own === null ? null : own.session;
    const t = of.rules.parseMark(at.sessionsOnMain.get(id) ?? '');
    return t === null || t.name === 'answer' ? null : t.session;
  };
  // What a run asks of an answer, asked again of one mark, and then what the commit itself records. The first that fails
  // gives the words after the id; null when none does.
  const refusalOf = async (a: SpoolAnswer): Promise<string | null> => {
    const session = sessionOf(a.session);
    if (session === null) return 'session';
    const { entry, failed } = await checked(of, at, a, session);
    if (failed !== null) return isReceiptReason(failed.reason) ? failed.reason : 'signature';
    if (of.refOf(a.item) === null) return 'not-waiting';
    const words = of.wordsFor(o.repo, at.main, a);
    if (words === null || words === 'unread') return 'barred';
    if (!words.before.every((l) => messageLines.has(l))) return 'words missing';
    if (of.again?.recorded !== undefined && of.again.recorded(o.repo, o.commit, a, entry) !== true) return 'not as signed';
    return null;
  };
  const passed: string[] = [];
  let code = 0;
  const whyNot = async (rid: string, carried: SpoolAnswer[]): Promise<string | null> => {
    // An id a run has refused stays refused, with the reason recorded then; the record is only read here.
    const dead = carried.length > 0 ? refused.get(rid) : undefined;
    if (dead !== undefined) return dead;
    // Two answers to one item: none of them is taken, since who writes the message picks their order.
    if (carried.some((a) => answers.some((x) => x.item === a.item && x.id !== rid))) return 'answered';
    for (const a of carried) {
      const reason = await refusalOf(a);
      if (reason !== null) return reason;
    }
    return null;
  };
  // The ids named come first. Every other mark of the commit is checked too: one nobody named still counts its item among
  // those restsOn leaves out, so a change there would pass unseen. It gets no receipt, since nobody asked for it.
  // One is passed over only when all its marks are for items that named ids have marks for too: the named id's line, a
  // refusal then, already says that clash.
  const namedItems = new Set(answers.filter((a) => ids.includes(a.id)).map((a) => a.item));
  const others = new Set(answers.filter((a) => !ids.includes(a.id) && !namedItems.has(a.item)).map((a) => a.id));
  for (const rid of [...ids, ...others]) {
    const carried = answers.filter((a) => a.id === rid);
    const reason = await whyNot(rid, carried);
    if (carried.length > 0 && reason === null) {
      if (ids.includes(rid)) passed.push(rid);
    } else {
      lines.push(reason === null ? `refused ${rid}` : `refused ${rid} ${reason}`);
      code = 1;
    }
  }
  const rests = of.again?.restsOn?.(o.repo, at.main, o.commit, [...new Set(answers.map((a) => a.item))]) ?? [];
  for (const line of rests) lines.push(`refused ${o.commit} also rests on these words: ${visibleLine(line)}`);
  if (rests.length > 0) return 1;
  // A new outbox folder's own entry in the spool is made durable before a receipt goes into it.
  if (passed.length > 0 && outboxOk(o.spool)) ensureOutbox(o.spool);
  const sent = sendLanded(o, passed, lines, code);
  // An accepted answer leaves the picked file only once its receipt is out, and only when the message carries the picked
  // one's own mark: with other words under the same id it stays. Its session stays for a run's own cleanup.
  if (passed.length === 0 || !outboxOk(o.spool)) return sent.code;
  // The receipts are on disk before the picked file is touched.
  durable(join(o.spool, 'outbox'));
  const own = passed.filter((rid) => {
    const a = picked.answers.get(rid);
    const ref = a === undefined ? null : of.refOf(a.item);
    const line = a === undefined || ref === null ? null : of.rules.answerMark(a, ref);
    return line !== null && messageLines.has(line);
  });
  if (own.length > 0) {
    for (const rid of own) picked.answers.delete(rid);
    writePicked(o.spool, picked);
    durable(o.spool);
  }
  return sent.code;
}

const lineOf = (repo: string, main: string): Set<string> => firstParentLine(repo, main).line;

export function answersFor(of: AnswersCase): {
  run(o: RunInput): Promise<Result>;
  landed(o: LandedInput): Result;
  landedAgain(o: LandedInput & { hostname: string }): Promise<Result>; // what commandFor calls for a case with `again`
} {
  return { run: (o) => run(of, o), landed: (o) => landed(of, o), landedAgain: (o) => landedAgain(of, o) };
}

// ---- the command ----

export function commandFor(caseOf: (io: AnswersIO) => AnswersCase, home: { repo?: string; host(): string | null }): AnswersCommand {
  return async (args, io) => {
    const usage = (): number => {
      io.err(USAGE);
      return 2;
    };
    const show = (r: Result): number => {
      for (const l of r.lines) io.out(`${l}\n`);
      return r.code;
    };
    // The named project's host, else this Mac's setting; null when there is none.
    const hostOf = (): string | null => {
      if (io.project !== undefined) return io.project.host;
      try {
        return home.host();
      } catch {
        return null;
      }
    };
    const noHost = (): number => {
      io.err('no host setting\n');
      return 1;
    };
    try {
      if (args[0] === 'landed') {
        const [, commit, ...ids] = args;
        if (commit === undefined || !COMMIT40_RE.test(commit) || ids.length === 0 || !ids.every((x) => ANSWER_ID_RE.test(x))) return usage();
        const repo = io.project?.repo ?? home.repo;
        if (repo === undefined) {
          io.err('wideawake: which repository? Set defaultRepo in the adapter\n');
          return 2;
        }
        const of = caseOf(io);
        if (of.again === undefined) return show(answersFor(of).landed({ repo, spool: io.spool, commit, ids }));
        const hostname = hostOf();
        if (hostname === null) return noHost();
        return show(await answersFor(of).landedAgain({ repo: resolve(repo), spool: io.spool, commit, ids, hostname }));
      }
      let refuse: string | undefined;
      let rest = args;
      if (args[0] === 'refuse') {
        refuse = args[1];
        if (refuse === undefined || !ANSWER_ID_RE.test(refuse)) return usage();
        rest = args.slice(2);
      }
      let repo: string | undefined;
      let nowArg: string | undefined;
      for (let i = 0; i < rest.length; i += 2) {
        const flag = rest[i];
        const value = rest[i + 1];
        if (value === undefined || value === '' || value.startsWith('--')) return usage();
        if (flag === '--repo' && repo === undefined) repo = value;
        else if (flag === '--now' && nowArg === undefined) nowArg = value;
        else return usage();
      }
      const now = nowArg === undefined ? new Date() : new Date(nowArg);
      if (nowArg !== undefined && (!NOW_RE.test(nowArg) || Number.isNaN(now.getTime()))) return usage();
      const where = repo ?? io.project?.repo ?? home.repo;
      if (where === undefined) {
        io.err('wideawake: which repository? Give --repo, or defaultRepo in the adapter\n');
        return 2;
      }
      const hostname = hostOf();
      if (hostname === null) return noHost();
      return show(
        await answersFor(caseOf(io)).run({
          repo: resolve(where),
          spool: io.spool,
          now,
          nowGiven: nowArg !== undefined,
          hostname,
          ...(refuse === undefined ? {} : { refuse }),
        }),
      );
    } catch {
      io.err('wideawake answers failed\n');
      return 1;
    }
  };
}
