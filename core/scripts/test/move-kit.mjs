// Asks a project's principal for a move and writes their answer, as a test's project would hold both.
import path from 'node:path';
import fs from 'node:fs';
import { askedPaths, moveBrief } from '../lib/move-brief.mjs';
import { readProject } from '../lib/project.mjs';
import { recordsContext } from '../lib/records.mjs';
import { sh, write } from './land-kit.mjs';

export const briefPath = (name) => `docs/product/briefs/${name}.md`;

// Commits the open question to main, in the project's own folder of briefs, writes it answered and closed
// (or as `state` says) into the checkout without committing, and returns the trailer line that quotes the
// answer.
export function askMove(dir, { move = 'version', cur, to, hash, protectedPaths, name, answer = 'yes', day = '2026-12-01', state = 'closed' }) {
  const project = readProject(fs.readFileSync(path.join(dir, 'wideawake.yaml'), 'utf8')).value;
  const principal = project.principal.name;
  const file = `${recordsContext(project).briefsDir}${name}.md`;
  const asked = { move, cur, to, hash, protectedPaths: askedPaths({ protectedPaths, file, project }), name, asked: day, updated: day, principal };
  write(dir, { [file]: moveBrief(asked) });
  sh(dir, 'add', '--', file);
  sh(dir, 'commit', '-q', '-m', `ask ${name}`, '--', file);
  write(dir, { [file]: moveBrief({ ...asked, answer: `${principal}, "${answer}", ${day}`, state }) });
  return `Principal-words: ${name}#T1: "${answer}" (${day})`;
}
