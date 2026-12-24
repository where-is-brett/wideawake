// What a project on the core's records gets as its adapter: the build of the display, and the part the answers command
// asks. Git objects only, by commit id, as in read.ts; nothing is written. A failure to read is thrown, never taken for
// an answer of "not there"; only records that were read and are refused give that.

import type { AnswerEntry, Adapter, AnswersPart } from '../../mac/registry.ts';
import { commitOfMain } from '../../mac/main-commit.ts';
import { ID_RE } from '../../format/display.ts';
import { screenText } from '../../format/screen.ts';
import { cleanNote } from './clean.ts';
import {
  cleanEnv, clearEnvFor, coverage, gitTry, loadRecords, messageTrailers, overlay, principalChanges, readWordsTrailer, readYaml,
  refTree, refusedTrailer, useEnvFor, wordsContext,
} from './core.ts';
import type { CoreBrief, CoreChange, CoreRecords, CoreTurn } from './core.ts';
import { fieldsOf, hasProblem, mapRecords, outsideTurns, splitId } from './map.ts';
import type { CoreTree, OwnNote } from './map.ts';
import { readFolder } from './read.ts';

const PROJECT_FILE = 'wideawake.yaml';

// The core's git calls on this repository run in this environment, which is taken away on every way out.
function reading<T>(repo: string, read: () => T): T {
  try {
    useEnvFor(repo, { ...cleanEnv(repo), GIT_NO_LAZY_FETCH: '1' });
    return read();
  } finally {
    clearEnvFor(repo);
  }
}

function git(repo: string, args: string[]): string {
  const out = gitTry(repo, ...args);
  if (out === null) throw new Error('git');
  return out;
}

// Every turn of an item: one, when the records are sound.
function turnsOf(rec: CoreRecords, item: string): { b: CoreBrief; t: CoreTurn }[] {
  const { brief, n } = splitId(item);
  return rec.briefs.filter((b) => b.brief === brief).flatMap((b) => b.turns.filter((t) => t.n === n).map((t) => ({ b, t })));
}

// The one turn of an item, in the one brief of its name; else null.
function onlyTurn(rec: CoreRecords, item: string): { b: CoreBrief; t: CoreTurn } | null {
  if (rec.briefs.filter((b) => b.brief === splitId(item).brief).length !== 1) return null;
  const found = turnsOf(rec, item);
  return found.length === 1 ? found[0]! : null;
}

// What must be the same beside the signed fields: the core decides by it what an answer covers; the title is not among
// the fields; and text the card does not show can change what a yes means. The sections' own lines are left to the
// fields, so that a line broken in two changes nothing.
const placeOf = (tree: CoreTree, b: CoreBrief, t: CoreTurn): string => {
  const { title, bare } = outsideTurns(tree, b);
  return JSON.stringify([b.kind, b.stream, b.feature, b.piece, b.milestone, t.identity, title, bare]);
};

// A brief's text with one Answer line replaced, every line end kept.
function withAnswerLine(text: string, line: number, answer: string): string {
  const lines = text.split('\n');
  lines[line - 1] = `- Answer:${answer === '' ? '' : ` ${answer}`}${lines[line - 1]!.endsWith('\r') ? '\r' : ''}`;
  return lines.join('\n');
}

// A note for the person who runs the build: the id and the fixed reason, never a file's path. A name can itself be what
// must not be shown, so it is given only as an id the list could hold (a plan line keeps its label) and only past the
// screen. Such a name is short, so no line is cut.
function noteLine({ id, said, question, plan }: OwnNote): string {
  const line = `${id}: ${said}`;
  if ((plan || ID_RE.test(id)) && screenText(line) === null) return line;
  return `a ${question ? 'question' : 'part'} whose name cannot be shown: ${said}`;
}

const holds = (t: CoreTurn, text: string, day: string): boolean => t.answer.kind === 'principal' && t.answer.quote === text && t.answer.date === day;

// defaultRepo: the repository that holds the records, a full path. It is only given on, for the commands and the keeper.
export function recordsAdapter(of: { id: string; timeZone: string; defaultRepo?: string }): { timeZone: string; build: Adapter['build']; answers: AnswersPart; defaultRepo?: string } {
  const { id, timeZone, defaultRepo } = of;

  // Why the project file at this tree is not this adapter's; null when it is. `projectId` is null when the project
  // file does not load, and then the id cannot be asked.
  const notOurs = (tree: CoreTree, projectId: string | null): string | null => {
    if (projectId !== null && projectId !== id) return `the project file's id is "${projectId}", and this adapter's is "${id}"`;
    // From the file's own text: the loaded project says UTC where there is none.
    const zone = readYaml(tree.read(PROJECT_FILE)).value?.['time_zone'];
    if (zone !== undefined && zone !== timeZone) return `the project file's time_zone is "${String(zone)}", and this adapter's is "${timeZone}"`;
    return null;
  };

  // The items that wait at a commit, each as JSON so that no caller can change what is kept; null when the records
  // there are refused. A failure is never kept.
  const kept = new Map<string, Map<string, string> | null>();
  const entriesAt = (repo: string, commit: string): Map<string, string> | null => {
    const key = JSON.stringify([repo, commit]);
    const had = kept.get(key);
    if (had !== undefined) return had;
    const entries = reading(repo, () => {
      const tree = refTree(repo, commit);
      const mapped = mapRecords(tree, { commit, at: new Date().toISOString() });
      if ('refusal' in mapped) return null;
      const rec = loadRecords(tree);
      const out = new Map<string, string>();
      for (const item of mapped.display.items) {
        // The turn the list shows: the first of its brief and number that waits.
        const hit = turnsOf(rec, item.id).find((x) => x.t.needs === rec.project!.principal.name && x.t.answer.kind === 'none')!;
        const entry: AnswerEntry = { item: item.id, fields: item.fields.map((f) => ({ name: f.name, text: f.text })), place: placeOf(tree, hit.b, hit.t) };
        out.set(item.id, JSON.stringify(entry));
      }
      return out;
    });
    kept.set(key, entries);
    return entries;
  };

  const build: Adapter['build'] = (input) => {
    const read = readFolder(input.repo, input.now);
    if ('refusal' in read) throw new Error(read.refusal);
    const { display } = read;
    const line = reading(input.repo, () => notOurs(refTree(input.repo, display.built.commit), display.project.id));
    if (line !== null) throw new Error(cleanNote(line));
    // Of the core's problems only their number is given: one may quote a record.
    const problems = read.notes.length - read.own.length;
    const notes = [
      // First, so that a cut of the notes never hides it.
      ...(problems === 0 ? [] : [`${problems} problem${problems === 1 ? '' : 's'} in the records: with main checked out, scripts/status --check lists ${problems === 1 ? 'it' : 'them'}`]),
      ...read.own.map(noteLine),
    ];
    return notes.length > 0 ? { display, notes } : { display };
  };

  const answers: AnswersPart = {
    entryAt: ({ repo, commit, item }) => {
      const entry = entriesAt(repo, commit)?.get(item);
      return entry === undefined ? null : (JSON.parse(entry) as AnswerEntry);
    },

    wordsFor: ({ repo, commit, answer: { item, text, day } }) =>
      reading(repo, () => {
        const tree = refTree(repo, commit);
        const rec = loadRecords(tree);
        const wctx = wordsContext(tree.read(PROJECT_FILE));
        if (rec.project === null || wctx === null) return 'unread';
        const found = onlyTurn(rec, item);
        if (found === null || found.t.answerLine === 0) return null;
        const { b, t } = found;
        const answer = `${rec.project.principal.name}, "${text}", ${day}`;
        const before = `${wctx.trailer}: ${b.brief}#T${t.n}: "${text}" (${day})`;

        // Both are read back with the core's own readers.
        const after = overlay(tree, new Map([[b.file, withAnswerLine(tree.read(b.file)!, t.answerLine, answer)]]));
        const landed = onlyTurn(loadRecords(after), item);
        if (landed === null || !holds(landed.t, text, day)) return null;
        const trailers = messageTrailers(`answers\n\n${before}\n`);
        const said = trailers.length === 1 && trailers[0]!.key === wctx.trailer ? readWordsTrailer(trailers[0]!.value) : null;
        if (said === null || said.brief !== b.brief || said.turn !== t.n || said.quote !== text || said.date !== day) return null;

        // And the core is asked whether that one line covers the answer, and whether it would refuse it.
        const changes = principalChanges(tree, after).filter((c) => c.kind === 'answer' && c.where === `${b.brief}#T${t.n}`);
        if (changes.length !== 1 || coverage(changes, trailers, after, [], wctx).uncovered.length > 0) return null;
        if (refusedTrailer(tree, trailers, day) !== null) return null;
        return { answer, before: [before] };
      }),

    recorded: ({ repo, commit, answer: { item, text, day }, entry }) =>
      reading(repo, () => {
        const tree = refTree(repo, commit);
        const rec = loadRecords(tree);
        if (rec.project === null) return false;
        const found = onlyTurn(rec, item);
        if (found === null) return false;
        const { b, t } = found;
        // Any problem of the brief: the core reads the first Answer line, and says of another line only that it is there.
        if (hasProblem(b, rec.problems)) return false;
        const signed = (fields: { name: string; text: string }[]): string => JSON.stringify(fields.filter((f) => f.name !== 'by').map((f) => [f.name, f.text]));
        return (
          t.protectedPaths === null &&
          t.settles === null &&
          holds(t, text, day) &&
          signed(fieldsOf(b, t, rec.problems, outsideTurns(tree, b).bare)) === signed(entry.fields) &&
          placeOf(tree, b, t) === entry.place
        );
      }),

    // What else the commit changes that rests on these answers' words: everything of the principal's that nothing covers
    // once the answers themselves, and the words lines that are theirs, are taken out.
    restsOn: ({ repo, parent, commit, items }) =>
      reading(repo, () => {
        const before = refTree(repo, parent);
        const landed = refTree(repo, commit);
        const project = before.read(PROJECT_FILE);
        const wctx = wordsContext(project);
        // The landed records are read under the project of before, as the core reads them.
        const rec = loadRecords(overlay(landed, new Map([[PROJECT_FILE, project]])));
        const emptied = new Map<string, string>();
        const theirs: { quote?: string; date?: string }[] = [];
        const asked = items.map(splitId);
        for (const item of items) {
          for (const { b, t } of turnsOf(rec, item)) {
            if (t.answer.kind === 'principal') theirs.push(t.answer);
            if (t.answerLine !== 0) emptied.set(b.file, withAnswerLine(emptied.get(b.file) ?? landed.read(b.file)!, t.answerLine, ''));
          }
        }
        const after = overlay(landed, emptied);
        const message = git(repo, ['log', '-1', '--no-notes', '--no-show-signature', '--encoding=UTF-8', '--format=%B', commit]);
        const lines = messageTrailers(message).filter((line) => {
          if (line.key !== wctx?.trailer) return false;
          const said = readWordsTrailer(line.value);
          if (said === null) return true;
          if (said.brief !== undefined) return !asked.some((a) => a.brief === said.brief && a.n === said.turn);
          return !theirs.some((a) => a.quote === said.quote && a.date === said.date);
        });
        const changes = principalChanges(before, after);
        const uncovered = new Set(coverage(changes, lines, after, [], wctx).uncovered);
        // The core lets any words line with the same words cover a new line, so one that rests on these answers' own words
        // and day is named all the same. Not so a scope or a Live entry: the core lets only a scope, plan or go-live turn
        // cover those, and a tap is always a piece turn, so theirs rests on another answer of the same words.
        const onTheirs = (c: CoreChange): boolean => c.kind === 'line' && theirs.some((a) => a.quote === c.quote && a.date === c.date);
        return changes.filter((c) => uncovered.has(c) || onTheirs(c)).map((c) => `${c.kind} ${c.where}`);
      }),

    ready: ({ repo }) =>
      reading(repo, () => {
        const tree = refTree(repo, commitOfMain((args) => git(repo, args)));
        const rec = loadRecords(tree);
        const line = notOurs(tree, rec.project?.project ?? null);
        if (line !== null) return line;
        const key = wordsContext(tree.read(PROJECT_FILE))?.trailer;
        if (key !== undefined && /^answer-/i.test(key)) return `the project file's words_trailer is "${key}": a line that begins with answer- would count as a mark`;
        return null;
      }),
  };

  return { timeZone, build, answers, ...(defaultRepo === undefined ? {} : { defaultRepo }) };
}
