// The brief that asks a project's principal for a move to another version of Wideawake, or for the
// files a version hands over. Its text is fixed: only its name, its dates and its answer are free.
import { VERSION_RE } from './version.mjs';
import { protectedMatcher } from './protected.mjs';
import { readProject } from './project.mjs';
import { readBrief, recordsContext } from './records.mjs';

// VERSION_RE without its anchors, to stand inside a question.
const VERSION = VERSION_RE.source.slice(1, -1);

// A question as a person reads it: its letters and numbers, in one form and one case, without the
// characters that show nothing. Of its dots, those between two numbers stay, one for a run of them.
function folded(question) {
  const form = question.normalize('NFKC').toLowerCase().normalize('NFKC');
  const kept = (form.match(/[\p{L}\p{N}.]/gu) ?? []).filter((c) => !/\p{Default_Ignorable_Code_Point}/u.test(c)).join('');
  return kept.replace(/\.+/g, '.').replace(/(?<!\p{N})\.|\.(?!\p{N})/gu, '');
}

// How a folded question starts when it asks a move.
const MOVE_RE = new RegExp(`^(?:movethisprojectfrom|takethefiles|run)${folded('Wideawake')}v?${VERSION}`);

const byBytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

// The paths a move's question names: those the move changes, and the brief itself where the project
// protects it, since the landing that uses the answer closes the brief. `file` is the brief's path.
export function askedPaths({ protectedPaths, file, project }) {
  return protectedMatcher(project)(file) ? [...new Set([...protectedPaths, file])] : protectedPaths;
}

// The text of the brief. A settle takes the files of `cur` and has no use for `to`. `hash` is that
// of the version the change log entry names; `answer` is the whole value of the Answer line.
export function moveBrief({ move, cur, to, hash, protectedPaths, name, asked, updated, principal, answer = '', state = 'open' }) {
  if (move !== 'version' && move !== 'settle') throw new Error(`move "${move}" is not version or settle`);
  if (move === 'version' && !to) throw new Error('a version move needs the version it moves to');
  const question = move === 'version'
    ? `Move this project from Wideawake ${cur} to ${to}?`
    : `Take the files Wideawake ${cur} hands over?`;
  const entry = move === 'version' ? to : cur;
  return [
    '---',
    `brief: ${name}`,
    'kind: plan',
    'stream:',
    'feature:',
    'piece:',
    `state: ${state}`,
    `updated: ${updated}`,
    '---',
    `# ${question}`,
    '',
    '## Where this sits',
    'Between pieces.',
    '',
    '## What it is for',
    "It changes the Wideawake files that judge this project's landings. Read the change log entry first.",
    '',
    '## Turns',
    '',
    `### T1: ${question}`,
    `- Needs: ${principal}`,
    '- Options: yes; no',
    '- Proposed: yes',
    `- Basis: sourced: change log entry ${entry}, ${hash}`,
    '- If otherwise: the project stays as it is',
    '- Meanwhile: work goes on as it is',
    `- Asked: ${asked}`,
    `- Protected: ${[...protectedPaths].sort(byBytes).join('; ')}`,
    answer === '' ? '- Answer:' : `- Answer: ${answer}`,
    '',
  ].join('\n');
}

// Whether a brief, read from `file`, is moveBrief's text for this move. Only its name, its dates, its
// answer and its state are free, and they are read from it. `asked` is the date the question must
// carry where another side of the brief fixes it.
export function isMoveBrief({ text, brief, file, move, project, asked }) {
  const turn = brief.turns[0];
  if (!turn) return false;
  const line = text.split('\n')[turn.answerLine - 1] ?? '';
  const answer = line.startsWith('- Answer: ') ? line.slice('- Answer: '.length) : '';
  return text === moveBrief({
    ...move, protectedPaths: askedPaths({ protectedPaths: move.protectedPaths, file, project }), name: brief.brief,
    asked: asked ?? turn.asked, updated: brief.updated, principal: project.principal.name, answer, state: brief.state,
  });
}

// The brief of a tree that a move is asked in: the open one that asks exactly this move and is not yet
// answered, else the first name for the move that no brief file has. The tree's project file reads.
export function briefFor(tree, move) {
  const project = readProject(tree.read('wideawake.yaml')).value;
  const ctx = recordsContext(project);
  const nameOf = (file) => file.slice(ctx.briefsDir.length, -'.md'.length);
  const files = tree.list(ctx.briefsDir).filter((p) => /^[^/]+\.md$/.test(p.slice(ctx.briefsDir.length))).sort();
  for (const file of files) {
    const text = tree.read(file);
    const brief = readBrief(text, file, ctx).value;
    const unanswered = brief.state === 'open' && brief.turns[0]?.answer.kind === 'none';
    if (unanswered && brief.brief === nameOf(file) && isMoveBrief({ text, brief, file, move, project })) return { name: brief.brief, open: true };
  }
  const settle = move.move === 'settle';
  const first = `${settle ? 'settle' : 'upgrade'}-${(settle ? move.cur : move.to).replaceAll('.', '-')}`;
  const taken = new Set(files.map(nameOf));
  let name = first;
  for (let n = 2; taken.has(name); n++) name = `${first}-${n}`;
  return { name, open: false };
}

// Whether a turn's question starts as one that asks a move. `Run Wideawake <v>` asks for the move to
// the administrator's folder, which moveBrief does not write. Spacing, marks around the words and
// characters that show nothing make no difference. Not recognised: letters of another script that
// look the same, a question in other words, markup made of letters or digits (an HTML tag or entity,
// a link's address), and a number before the question.
export function asksAMove(question) {
  return MOVE_RE.test(folded(question));
}

// Whether the quoted words are a yes: that word alone, in any case, with or without a full stop.
export function isYes(quote) {
  return /^yes\.?$/i.test(quote);
}
