// A made-up example adapter: a tea stand's record, mapped to the neutral display.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Display, Usage } from '../../../format/display.ts';
import { commitOfMain } from '../../../mac/main-commit.ts';
import type { NewsFile } from '../../../mac/registry.ts';
import { LOOSE, mapStatus } from './map.ts';
import type { NewsLine, StatusRecord } from './map.ts';

export const SPOOL = join(homedir(), 'wideawake-example', 'spool');
export const defaultRepo = '/Users/someone/tea-stand';
export const MARKER_FOLDERS: string[] = [];
export const timeZone = 'UTC';
export { HEAVY_ACTIONS, heavy, heavyGroup, heavyOn, heavyPins, heavyText } from './heavy.ts';
export { LOOSE, mapStatus };

const STATUS_FILE = 'docs/product/status.json';
const git = (repo: string, ...args: string[]): string =>
  execFileSync('/usr/bin/git', ['-C', repo, '--no-replace-objects', '--no-pager', ...args], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });

// The Monday of the week a time falls in, as a day.
function weekStart(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

// The example does not count tokens: it shows an empty usage when the folder can be read, and none when it cannot.
function readUsage(projectsDir: string, now: Date, allowance: Usage['allowance']): Usage | null {
  try {
    readdirSync(projectsDir);
  } catch {
    return null;
  }
  return { weekStart: weekStart(now), allowance, byModel: [], byPlace: [], outputByDay: [] };
}

export function build(input: {
  repo: string;
  now: Date;
  news: { snapshot: unknown; lines: NewsLine[] };
  allowance: Usage['allowance'];
  projectsDir: string;
  leftOut?: Set<string>;
}): { display: Display; news: NewsFile } {
  // One commit for both: the record read is the record of the commit named. The name "main" alone could be a tag.
  const commit = commitOfMain((args) => git(input.repo, ...args));
  const record = JSON.parse(git(input.repo, 'show', `${commit}:${STATUS_FILE}`)) as StatusRecord;
  const usage = readUsage(input.projectsDir, input.now, input.allowance);
  const display = mapStatus(record, { commit, at: input.now.toISOString() }, 2, input.news.lines, usage);
  return { display, news: input.news };
}
