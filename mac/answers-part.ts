// The case of an adapter's part `answers`, and its command. The part says how its questions are read. The keys of this
// Mac, the marks and their checks are the same for every part, so `mac/answers.ts` knows neither the key file nor the lines.
import { isPromise } from 'node:util/types';
import * as rules from '../format/answer-rules.js';
import { plainCopy } from '../format/certificate.js';
import { checkFieldsV2, hasBarred } from '../format/contract.js';
import type { KeyFileEntry } from '../format/contract.js';
import { ID_RE } from '../format/display.ts';
import type { Field } from '../format/display.ts';
import { keysOnThisMac } from './answer-keys.ts';
import type { Keys } from './answer-keys.ts';
import { commandFor } from './answers.ts';
import type { AnswersCase, SpoolAnswer } from './answers.ts';
import type { AnswerEntry, AnswersCommand, AnswersPart, AnswerWords } from './registry.ts';
import { visibleLine } from './shown.ts';

// What a part gets of an answer, and nothing else of it.
const given = (a: SpoolAnswer): { item: string; text: string; day: string } => ({ item: a.item, text: (a as SpoolAnswer & { text: string }).text, day: a.day });

// A part is run with its types stripped, so what it gives may be anything, and it may change it later. All of it is checked
// and copied here, where it comes in.

// A promise is not waited for. Its rejection is taken, so that its text never reaches the screen.
function taken(v: unknown): unknown {
  // By the built-in then: the promise's own catch may be anything.
  if (isPromise(v)) Promise.prototype.then.call(v, undefined, () => {});
  return v;
}

// A copy of a plain list, with every place an own value and nothing else on it; else null.
function listCopy(a: unknown): unknown[] | null {
  if (!Array.isArray(a) || Object.getPrototypeOf(a) !== Array.prototype || Reflect.ownKeys(a).length !== a.length + 1) return null;
  const out: unknown[] = [];
  for (let i = 0; i < a.length; i++) {
    const d = Object.getOwnPropertyDescriptor(a, String(i));
    if (d === undefined || !('value' in d) || d.enumerable !== true) return null;
    out.push(d.value);
  }
  return out;
}

// A copy of an entry, with a copy of each field; null when it has not the shape of one.
function entryCopy(v: unknown): Record<string, unknown> | null {
  const entry = plainCopy(v, ['item', 'fields']) ?? plainCopy(v, ['item', 'fields', 'place']);
  if (entry === null || typeof entry['item'] !== 'string' || (Object.hasOwn(entry, 'place') && typeof entry['place'] !== 'string')) return null;
  const fields = listCopy(entry['fields'])?.map((f) => plainCopy(f, ['name', 'text']));
  if (fields === undefined || !fields.every((f) => f !== null && typeof f['name'] === 'string' && typeof f['text'] === 'string')) return null;
  return { ...entry, fields };
}

// Whether an entry is well formed, which decides whether "changed" holds for good.
function wellFormed(entry: unknown, item: string): boolean {
  const v = entryCopy(entry);
  return v !== null && v['item'] === item && checkFieldsV2(v['fields'] as Field[]) === null;
}

// The words of a part: nothing barred, so each is one line of plain text.
function wordsCopy(v: unknown): AnswerWords | 'unread' | null {
  if (v === null || v === 'unread') return v;
  const words = plainCopy(v, ['answer', 'before']);
  const before = words === null ? null : listCopy(words['before']);
  if (words === null || before === null || ![words['answer'], ...before].every((t) => typeof t === 'string' && !hasBarred(t))) throw new Error('wordsFor');
  return { answer: words['answer'] as string, before: before as string[] };
}

// Anything but a list of texts stops the landing: a part that gives something else must not count as naming nothing.
function restsCopy(v: unknown): string[] {
  if (!Array.isArray(v)) throw new Error('restsOn');
  const out = Array.from({ length: v.length }, (_, i): unknown => v[i]);
  if (!out.every((line) => typeof line === 'string')) throw new Error('restsOn');
  return out as string[];
}

export function partCommand(
  part: AnswersPart,
  of: { project: string; timeZone: string; defaultRepo?: string; host(): string | null },
  keysOf: (project: string) => Promise<Keys> = keysOnThisMac, // another only in tests
): AnswersCommand {
  const caseOf = (): AnswersCase => {
    // Read once, in `ready`, and held for the run.
    let held: KeyFileEntry[] = [];
    // The items for which the part gave, in this run, something that is neither null nor a well formed entry. What the
    // command then says of them is never for good: it looks at the entry on main alone, and the fault may be elsewhere.
    const faulty = new Set<string>();
    return {
      project: of.project,
      zone: of.timeZone,
      prefix: 'answer-',
      label: 'lines:',
      rules,
      ready: async (at: { repo: string }) => {
        const got = await keysOf(of.project);
        if ('refusal' in got) return got.refusal;
        held = got.keys;
        if (part.ready === undefined) return null;
        const line = taken(part.ready({ repo: at.repo }));
        if (line === null) return null;
        if (typeof line !== 'string') throw new Error('ready');
        return visibleLine(line);
      },
      keys: () => held,
      // A malformed one is handed on as an empty object of ours, for the checks to refuse: the part's own could be refilled.
      entryAt: (repo, commit, item) => {
        const got = taken(part.entryAt({ repo, commit, item }));
        if (got === null) return null;
        const copy = entryCopy(got);
        if (!wellFormed(copy, item)) faulty.add(item);
        return copy ?? {};
      },
      entryValid: (entry, item) => !faulty.has(item) && wellFormed(entry, item),
      refOf: (item) => (ID_RE.test(item) ? item : null),
      wordsFor: (repo, commit, answer) => {
        if (part.wordsFor !== undefined) return wordsCopy(taken(part.wordsFor({ repo, commit, answer: given(answer) })));
        const line = rules.answerLine(answer);
        return line === null ? null : { answer: line, before: [] };
      },
      placeOf: (entry) => (entry as AnswerEntry).place ?? '',
      again: {
        ...(part.recorded === undefined
          ? {}
          : { recorded: (repo, commit, answer, entry) => taken(part.recorded!({ repo, commit, answer: given(answer), entry: entry as AnswerEntry })) as boolean }),
        ...(part.restsOn === undefined ? {} : { restsOn: (repo, parent, commit, items) => restsCopy(taken(part.restsOn!({ repo, parent, commit, items }))) }),
      },
    };
  };
  return commandFor(caseOf, { ...(of.defaultRepo === undefined ? {} : { repo: of.defaultRepo }), host: () => of.host() });
}
