#!/usr/bin/env node
// The installed command: it works for the folder it is run in, whose adapters and deploy tool it uses.
import { splitGlobal } from '../mac/machine-project.ts';
import { adaptersRoot, projects, useProjectFolder } from '../mac/registry.ts';
import { main } from '../mac/wideawake.ts';

// The commands that need an adapter; push needs one only with --build.
const NEEDING = new Set(['build', 'allowance', 'chat', 'lead', 'selftest', 'answers', 'heavy', 'answer-key']);

// The line that stops a command before it starts: no adapter in the folder, or several and none named.
function refusal(argv: string[]): string | null {
  const split = splitGlobal(argv);
  // main says what is wrong with the two leading options.
  if (split === 'usage') return null;
  const [cmd = '', ...rest] = split.rest;
  if (!NEEDING.has(cmd) && !(cmd === 'push' && rest.includes('--build'))) return null;
  // Asked for first, so that a bad WIDEAWAKE_ADAPTERS is one line and any other error is still seen.
  try {
    adaptersRoot();
  } catch (e) {
    return (e as Error).message;
  }
  const names = projects();
  if (names.length === 0) return "wideawake: no adapters/<name>/index.ts in this folder; run it in your dashboard's folder";
  // Only build and push take --project of their own.
  const takesProject = cmd === 'build' || cmd === 'push';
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
process.exit(await main(argv));
