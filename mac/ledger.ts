import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { runLedger } from './ledger/run.ts';
import { loadAdapter, projects } from './registry.ts';

// node mac/ledger.ts [--repo <path>]... [--lead <path>] [--out <dir>] [--days <n>]
// Writes ledger.csv and summary.md, rewritten whole. Runs with no model; installs nothing.

const USAGE = 'usage: node mac/ledger.ts [--repo <path>]... [--lead <path>] [--out <dir>] [--days <n>]\n';

// This repository's main checkout, also when run from one of its worktrees.
function thisRepo(): string {
  const common = execFileSync('/usr/bin/git', ['-C', import.meta.dirname, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { env: { PATH: '/usr/bin:/bin' } })
    .toString('utf8')
    .trim();
  return dirname(common);
}

export async function main(argv: string[]): Promise<number> {
  const repos: string[] = [];
  let lead: string | undefined;
  let out: string | undefined;
  let days = 14;
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (value === undefined) return (process.stderr.write(USAGE), 2);
    if (flag === '--repo') repos.push(resolve(value));
    else if (flag === '--lead') lead = resolve(value);
    else if (flag === '--out') out = resolve(value);
    else if (flag === '--days' && /^[1-9]\d{0,2}$/.test(value)) days = Number(value);
    else return (process.stderr.write(USAGE), 2);
  }
  const defaults: string[] = [];
  let spool: string | undefined;
  for (const p of projects()) {
    const a = (await loadAdapter(p))!;
    if (a.defaultRepo !== undefined) defaults.push(a.defaultRepo);
    spool ??= a.SPOOL;
  }
  // Beside the spool: the same base folder, given at deploy by the adapter.
  out ??= join(dirname(spool ?? join(homedir(), 'ledger-base', 'spool')), 'ledger');
  if (repos.length === 0) repos.push(...defaults, thisRepo());
  lead ??= defaults[0] ?? repos[0]!;
  if (!repos.includes(lead)) repos.push(lead);
  const ok = runLedger({ projectsDir: join(homedir(), '.claude', 'projects'), repos, lead, now: new Date(), days, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, out });
  if (!ok) return (process.stderr.write('a session record could not be read; nothing was written\n'), 1);
  process.stdout.write(`wrote ledger.csv and summary.md in ${out}\n`);
  return 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
