// What the files about plan-upgrade's printing share: a project installed by the real released 0.1.0,
// this tree installed as a later version, and the texts the command prints, taken out by their borders.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { versionDir } from '../lib/version.mjs';
import { write } from './land-kit.mjs';
import { kitGit, versionCopy } from './install-kit.mjs';
import { frozenProject, ran, run, runScript, today } from './frozen-kit.mjs';
import { logUpgrade } from './sha256-kit.mjs';

// Each walking row runs several real landings, and one of them may take the whole limit of a command (frozen-kit.mjs).
export const LIMIT = { timeout: 1_800_000 };
export const HANDOVER = ['land', 'check', 'status'];
export const BRIEFS = 'docs/product/briefs';

// This tree's core installed as `version` in the project's home, and a clone whose change log names it.
export function install(p, version, { edit, entries = [{ version: '0.1.0', hash: p.hash }] } = {}) {
  const copy = versionCopy(p.home, version, { edit });
  const all = [{ version, hash: copy.hash }, ...entries];
  return { copy, entries: all, from: p.clone(all) };
}

export const noted = (dir) => {
  for (const name of HANDOVER) fs.appendFileSync(path.join(dir, 'core', 'scripts', 'handover', name), '# a tea stand note\n');
};

// The next version with the three scripts of the released 0.1.0, which this tree's differ from.
export const sameScripts = (p) => (dir) => {
  for (const name of HANDOVER) fs.copyFileSync(path.join(versionDir(p.home, '0.1.0'), 'core', 'scripts', 'handover', name), path.join(dir, 'core', 'scripts', 'handover', name));
};

export const commandOf = (p, version) => path.join(versionDir(p.home, version), 'core', 'scripts', 'plan-upgrade.mjs');
export const plan = (p, of, args) => run(p, process.execPath, [commandOf(p, of), ...args]);
export const planned = (p, of, args) => ran(plan(p, of, args), 'plan-upgrade').stdout;

// The texts between the borders, each with its last line end: the brief (null where one is open
// already), the message file's and the command; and where the brief goes.
export function blocks(out) {
  const texts = [...out.matchAll(/^----------\n([\s\S]*?\n)----------$/gm)].map((m) => m[1]);
  assert.ok(texts.length === 2 || texts.length === 3, `the bordered texts of:\n${out}`);
  const file = /^1\. Save the text between the lines as (\S+\.md), /m.exec(out)?.[1] ?? null;
  const [command, message, brief = null] = [...texts].reverse();
  const answer = /^- Answer: .*<the answer>.*$/m.exec(out)[0];
  return { file, brief, message, answer, command: command.trimEnd() };
}

// The printed brief answered as the output says: its state closed and the answer line it shows, filled in.
export const answeredText = ({ brief, answer }, day, quote) => brief
  .replace('state: open', 'state: closed')
  .replace('- Answer:\n', `${answer.replace('<the answer>', quote).replace('<YYYY-MM-DD>', day)}\n`);

// Runs the printed command with `message` as its message file.
function landWith(p, command, message) {
  const file = path.join(p.tmp, 'upgrade-message.txt');
  fs.writeFileSync(file, message);
  return run(p, '/bin/sh', ['-c', command.replace('<message file>', file)]);
}

// Lands the printed brief, records a yes as it says, and runs the printed command: first with the
// message as printed, which land upgrade refuses, then with the answer and its day filled in.
export function walk(p, out) {
  const printed = blocks(out);
  const { file, brief, message, command } = printed;
  const day = today();
  write(p.repo, { [file]: brief });
  ran(runScript(p, 'land', ['pages', '-m', 'Ask about the move']), 'land pages');
  write(p.repo, { [file]: answeredText(printed, day, 'yes') });
  const marked = landWith(p, command, message);
  assert.deepEqual([marked.status, marked.stderr], [1, "land: refused: land upgrade needs the principal's dated words: a Principal-words trailer in the landing message\n"]);
  ran(landWith(p, command, message.replace('<the answer>', 'yes').replace('<YYYY-MM-DD>', day)), command);
  logUpgrade(p.repo);
}

// A project already on this tree's 0.1.1.
export function onThisTree() {
  const p = frozenProject();
  const first = install(p, '0.1.1');
  walk(p, planned(p, '0.1.1', ['--from', first.from]));
  return { p, first };
}

export const pinOn = (p) => /^wideawake: (.*)$/m.exec(kitGit(p.repo, 'show', 'main:wideawake.yaml'))[1];
export const checked = (p) => ran(runScript(p, 'check', []), 'scripts/check');
export const nothingLeft = (v) => `the project is on ${v} and holds everything it hands over\n`;

// Commits files on the project's main as they are, past the landing: the state a row starts from.
export function setUp(p, files) {
  write(p.repo, files);
  kitGit(p.repo, 'add', '-A');
  kitGit(p.repo, 'commit', '-q', '-m', 'set up the row');
}

export const yamlOf = (p) => kitGit(p.repo, 'show', 'main:wideawake.yaml');
