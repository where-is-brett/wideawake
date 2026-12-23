#!/usr/bin/env node
// The installed command: it works for the folder it is run in, whose adapters and deploy tool it uses.
import { keep, KEEP_USAGE } from '../mac/keeper.ts';
import { splitGlobal } from '../mac/machine-project.ts';
import { adaptersRoot, projects, useProjectFolder } from '../mac/registry.ts';
import { main } from '../mac/wideawake.ts';

// The commands that need an adapter; push needs one only with --build.
const NEEDING = new Set(['build', 'allowance', 'chat', 'lead', 'selftest', 'answers', 'heavy', 'answer-key', 'keeper']);

// The line that stops a command before it starts: no adapter in the folder, or several and none named.
function refusal(argv: string[]): string | null {
  const split = splitGlobal(argv);
  // main says what is wrong with the two leading options.
  if (split === 'usage') return null;
  const [cmd = '', ...rest] = split.rest;
  if (!NEEDING.has(cmd) && !(cmd === 'push' && rest.includes('--build'))) return null;
  if (cmd === 'keeper') {
    if ('list' in split) return KEEP_USAGE;
    // With it, any folder would pass for the project's.
    if (process.env['WIDEAWAKE_ADAPTERS'] !== undefined) return 'keeper: WIDEAWAKE_ADAPTERS is set; it serves the adapters of the folder it is started in';
  }
  // Asked for first, so that a bad WIDEAWAKE_ADAPTERS is one line and any other error is still seen.
  try {
    adaptersRoot();
  } catch (e) {
    return (e as Error).message;
  }
  const names = projects();
  if (names.length === 0) return "wideawake: no adapters/<name>/index.ts in this folder; run it in your dashboard's folder";
  // Only build, push and keeper take --project of their own.
  const takesProject = cmd === 'build' || cmd === 'push' || cmd === 'keeper';
  const named = 'list' in split || (takesProject && rest.includes('--project'));
  if (names.length === 1 || named) return null;
  const how = takesProject
    ? 'name one with --project <name>'
    : cmd === 'selftest'
      ? 'selftest needs a folder with one'
      : 'name one before the command, with --list <path> --project <name>';
  return `wideawake: more than one adapter here (${names.join(', ')}); ${how}`;
}

useProjectFolder(process.cwd());
const argv = process.argv.slice(2);
const line = refusal(argv);
if (line !== null) {
  process.stderr.write(`${line}\n`);
  process.exit(2);
}
// The keeper goes on after this line, until something ends it.
if (argv[0] === 'keeper') process.exitCode = await keep(argv.slice(1), import.meta.filename);
else process.exit(await main(argv));
