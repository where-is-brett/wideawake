// Names the failed tests of a TAP report as GitHub's error lines, which stand on the run's page for everybody; the
// log itself is shown only to somebody signed in. `node scripts/failed-tests.ts <report>`.
import { readFileSync } from 'node:fs';

// GitHub cuts a longer text at its end, where the most telling lines are.
const START = 700;
const END = 2300;

const inText = (s: string): string => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const inProperty = (s: string): string => inText(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
const shorter = (s: string): string => (s.length <= START + END ? s : `${s.slice(0, START)}\n[...]\n${s.slice(-END)}`);

/** One line for each test that failed itself: not for one that failed only through a test in it, nor for one still to do. */
export function failedTests(tap: string): string[] {
  const lines = tap.split('\n');
  const found: string[] = [];
  // The names of the tests that are open around a line, by how far they are set in.
  const names: string[] = [];
  for (const [i, line] of lines.entries()) {
    const opened = /^( *)# Subtest: (.*)$/.exec(line);
    if (opened !== null) {
      const depth = opened[1]!.length / 4;
      names.length = depth;
      names[depth] = opened[2]!;
      continue;
    }
    const failed = /^( *)not ok \d+/.exec(line);
    if (failed === null || / # (?:TODO|SKIP)\b/i.test(line)) continue;
    const said: string[] = [];
    if (lines[i + 1] === `${failed[1]}  ---`) {
      for (let k = i + 2; k < lines.length && lines[k] !== `${failed[1]}  ...`; k += 1) said.push(lines[k]!.slice(failed[1]!.length + 2));
    }
    if (said.includes("failureType: 'subtestsFailed'")) continue;
    const name = names.slice(0, failed[1]!.length / 4 + 1).join(' > ');
    // What it said is the key `error` with all that is set in under it; where it stands is the key `location`.
    const from = said.findIndex((l) => l.startsWith('error:'));
    const to = said.findIndex((l, k) => k > from && /^\S/.test(l));
    const error = from === -1 ? '' : said.slice(from, to === -1 ? undefined : to).join('\n');
    const where = said.find((l) => l.startsWith('location:')) ?? '';
    found.push(`::error title=${inProperty(name.slice(0, 200))}::${inText(shorter(`${where}\n${error}`))}`);
  }
  return found;
}

if (import.meta.main) {
  const found = failedTests(readFileSync(process.argv[2]!, 'utf8'));
  process.stdout.write(`${found.length > 0 ? found.join('\n') : 'the report names no failed test'}\n`);
}
