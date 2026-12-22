import { execFileSync } from 'node:child_process';
import type { GitFacts } from './collect.ts';

// What git says a piece changed. Commit messages and notes are searched for a stated number and
// nothing else: no message, author or path text is returned.

const WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const NUM = `(\\d+|${WORDS.join('|')})`;
// A count, not a label: "Task 3 fix round 1" and "one read-only test run" state no number of rounds or reads.
const ROUNDS_RE = new RegExp(`(?<!\\b(?:task|round|step|piece)\\s+)\\b${NUM}\\s+fix\\s+rounds?(?![\\w-])(?!\\s+\\d)`, 'i');
const READS_RE = new RegExp(`(?<!\\b(?:task|round|step|piece)\\s+)\\b${NUM}(?:\\s+(?:fresh|hostile|opus|sonnet|haiku|design|plan|code|final|whole-branch))*\\s+(?:reads?|readers?)(?![\\w-])`, 'i');

function git(repo: string, args: string[]): string | null {
  try {
    return execFileSync('/usr/bin/git', ['-C', repo, ...args], { env: { PATH: '/usr/bin:/bin' }, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8');
  } catch {
    return null;
  }
}

function stated(text: string, re: RegExp): number | null {
  const m = re.exec(text);
  if (m === null) return null;
  const w = m[1]!.toLowerCase();
  const i = WORDS.indexOf(w);
  return i >= 0 ? i + 1 : Number(w);
}

// The piece's own note: "<date>-<piece>.md" or "<date>-<piece>-build.md", not a longer name that starts the same.
const noteFor = (file: string, slug: string): boolean => {
  const m = /^\d{4}-\d{2}-\d{2}-(.+)$/.exec(file);
  return m !== null && (m[1] === `${slug}.md` || m[1] === `${slug}-build.md`);
};

// The commit the branch was created from, by its own reflog; null when the reflog does not say.
function baseOf(repo: string, ref: string): string | null {
  const log = git(repo, ['reflog', 'show', '--format=%H%x09%gs', ref]);
  if (log === null) return null;
  const created = log
    .split('\n')
    .filter((l) => l.includes('\tbranch: Created from'))
    .pop();
  return created === undefined ? null : created.split('\t')[0]!;
}

// null when no listed repo has a branch for the piece, or its start cannot be found.
export function gitFacts(repos: string[], piece: string): GitFacts | null {
  if (piece === 'lead' || piece === 'unnamed' || piece.includes(':')) return null;
  for (const repo of repos) {
    for (const branch of [`piece/${piece}`, piece]) {
      const ref = `refs/heads/${branch}`;
      if (git(repo, ['rev-parse', '--verify', '--quiet', ref]) === null) continue;
      const base = baseOf(repo, ref);
      if (base === null) return null;
      const range = `${base}..${ref}`;
      const list = git(repo, ['rev-list', '--first-parent', '--no-merges', range]);
      // Without rename detection a renamed file counts as the old path and the new one.
      const stat = git(repo, ['log', '--first-parent', '--no-merges', '--no-renames', '--numstat', '--format=', range]);
      const touched = git(repo, ['log', '--first-parent', '--no-merges', '--no-renames', '--diff-filter=AM', '--name-only', '--format=', range]);
      if (list === null || stat === null || touched === null) return null;
      const files = new Set<string>();
      let linesAdded = 0;
      let linesRemoved = 0;
      for (const line of stat.split('\n')) {
        const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
        if (m === null) continue;
        if (m[1] !== '-') linesAdded += Number(m[1]);
        if (m[2] !== '-') linesRemoved += Number(m[2]);
        files.add(m[3]!);
      }
      const bodies = (git(repo, ['log', '--first-parent', '--format=%x01%B', range]) ?? '').split('\x01').filter((b) => /^Rulings:/.test(b));
      const rulings = bodies[0] ?? '';
      let fixRounds = stated(rulings, ROUNDS_RE);
      let reads = stated(rulings, READS_RE);
      const slug = piece.replace(/\//g, '-');
      const notes = (git(repo, ['ls-tree', '--name-only', ref, 'docs/build-notes/']) ?? '')
        .split('\n')
        .filter((p) => noteFor(p.split('/').pop() ?? '', slug))
        .sort();
      for (const p of notes) {
        if (fixRounds !== null && reads !== null) break;
        const text = git(repo, ['show', `${ref}:${p}`]) ?? '';
        fixRounds ??= stated(text, ROUNDS_RE);
        reads ??= stated(text, READS_RE);
      }
      return {
        commits: list.split('\n').filter((l) => l !== '').length,
        files: files.size,
        linesAdded,
        linesRemoved,
        testFiles: new Set(touched.split('\n').filter((f) => /\.test\./.test(f))).size,
        fixRounds,
        reads,
      };
    }
  }
  return null;
}
