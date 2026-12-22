// As land-at.mjs, for rows that need a clock and not only a day: argv[2] is the instant the landing
// runs at, an ISO time, and the rest is the command line. No environment variable can set it.
import { run } from '../land.mjs';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';

// Test kits only: when the repository carries wideawake-kit.formlog, one line per run says which
// form ran on which object format. The core never reads this key.
{
  const git = (...a) => spawnSync('git', a, { encoding: 'utf8', env: cleanEnvCarryingNothing() });
  const g = git('config', '--get', 'wideawake-kit.formlog');
  const logPath = g.status === 0 ? g.stdout.trim() : '';
  if (logPath !== '') {
    const f = git('rev-parse', '--show-object-format');
    fs.appendFileSync(logPath, `${process.argv[3]}\t${f.stdout.trim()}\n`);
  }
}

process.exitCode = await run(process.argv.slice(3), { now: new Date(process.argv[2]) });
