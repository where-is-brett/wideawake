// What the upgrade tests share about the hand-over scripts: a project that already holds the three
// this checkout ships, with its own check in another file, so that a move changes none of them; and
// a copy of a script for a made-up root of the system form. A row that wants a script to change
// edits the version, not the project.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sh, write } from './land-kit.mjs';
import { HANDOVER } from '../lib/move.mjs';

const FROM = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'handover');
export const PROJECT_CHECK = 'scripts/project-check';
export const shipped = (name) => fs.readFileSync(path.join(FROM, name), 'utf8');

// Commits the three scripts (`text(name)` gives each one's bytes) and the project's check, which
// passes unless its body is given.
export function holdScripts(dir, { text = shipped, check = 'exit 0' } = {}) {
  write(dir, { [PROJECT_CHECK]: `#!/bin/sh\n${check}\n`, ...Object.fromEntries(HANDOVER.map((n) => [`scripts/${n}`, text(n)])) });
  for (const p of [PROJECT_CHECK, ...HANDOVER.map((n) => `scripts/${n}`)]) fs.chmodSync(path.join(dir, p), 0o755);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'the scripts');
}

// The shipped script for another root: four lines replaced, each of which must be there once.
export function scriptFor(name, { sys, uid, up, trust }) {
  let lines = shipped(name).split('\n');
  for (const [line, to] of [
    ['SYS=/usr/local/lib/wideawake', `SYS=${sys}`],
    ['ROOT_UID=0', `ROOT_UID=${uid}`],
    ["UP='/ /usr /usr/local /usr/local/lib'", `UP='${up.join(' ')}'`],
    ['TRUST=', `TRUST=${trust}`],
  ]) {
    assert.equal(lines.filter((l) => l === line).length, 1, `${name}: ${line}`);
    lines = lines.map((l) => (l === line ? to : l));
  }
  return lines.join('\n');
}

// An edit for versionCopy: the version's three commands become short ones that answer the trial as the
// real ones do. For rows about what follows the trial; its own rows run the real commands.
export function quickCommands(dir) {
  const put = (name, lines) => fs.writeFileSync(path.join(dir, 'core/scripts', name), `${lines.join('\n')}\n`);
  put('status.mjs', [
    "import fs from 'node:fs';",
    "import { fsTree } from './lib/tree.mjs';",
    "import { buildStatus, renderStatusMd, statusJsonText } from './lib/report.mjs';",
    "if (process.argv[2] !== '--check') {",
    '  const tree = fsTree(process.cwd());',
    "  fs.writeFileSync('docs/product/status.json', statusJsonText(tree));",
    "  fs.writeFileSync('docs/product/status.md', renderStatusMd(buildStatus(tree)));",
    '}',
  ]);
  put('land.mjs', ["process.stderr.write('land: refused: nothing to land\\n');", 'process.exitCode = 1;']);
  put('check.mjs', ["process.stderr.write('usage: check\\n');", 'process.exitCode = 2;']);
}
