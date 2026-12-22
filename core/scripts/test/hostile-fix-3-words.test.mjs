// The filter word rules (env as a first word, NAME+= words, the
// value of a NAME=value word judged by where it ends up) and the hooks-block line. Made-up data only. Run with
// `node --import ./core/scripts/test/isolated-home.mjs --test <file>`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as decls from '../lib/hook-decls.mjs';
import { overlay } from '../lib/tree.mjs';
import { mkTmp, pieceRepo, refuses, sh, succeeds } from './land-kit.mjs';

const PIECE = ['piece', 'order-form'];
const away = () => ({ HOME: mkTmp('hf3-home-'), XDG_CONFIG_HOME: mkTmp('hf3-xdg-') });
const UNJUDGED = /^land: refused: the repository's filter fake runs a command that cannot be judged$/;
const IN_TREE = /^land: refused: the repository's filter fake runs tools\/fmt\.py, a file in the work tree$/;
const ruleRepo = () =>
  pieceRepo({ extra: { '.gitattributes': 'big.txt filter=fake\n', 'big.txt': 'big\n', 'tools/fmt.py': 'print("x")\n' } });

// ---- the word rules ----

for (const [what, cmd] of [
  ['env as the first word, then a program in the tree', 'env FOO=1 tools/fmt.py'],
  ['ENV in capitals as the first word', 'ENV FOO=1 cat'],
  ['a leading NAME+= word', 'FOO+=x cat'],
  ['a later NAME+= word', 'cat PATH+=tools'],
  ["the reader's case: env sets PYTHONPATH, python3 runs a module from the tree", 'env PYTHONPATH=tools python3 -m fmt'],
  ['an absolute path whose last part is env', '/usr/bin/env FOO=1 cat'],
  ['a relative path whose last part is env', './env FOO=1 cat'],
  ['a NAME= word in third place', 'cat x FOO=1'],
  ['a NAME+= word in third place', 'cat x FOO+=1'],
]) {
  test(`${what} (${cmd}) cannot be judged`, () => {
    const dir = ruleRepo();
    sh(dir, 'config', 'filter.fake.smudge', cmd);
    refuses(dir, PIECE, away(), UNJUDGED);
  });
}

// the named list (STARTERS, INTERPRETER): its own line, judged after the words
const LISTED = /^land: refused: the repository's filter fake starts a shell, an interpreter or a program that only starts another; put the command in an executable file outside the project and name that file$/;
for (const [what, cmd] of [
  ['ENV in capitals, a pin', 'ENV'],
  ['class a, bare: nice', 'nice cat'],
  ['class a, a path: nice', '/usr/bin/nice cat'],
  ['class a, bare: xargs', 'xargs cat'],
  ['class a, a path: sudo', '/usr/bin/sudo cat'],
  ['class b, bare: sh', 'sh'],
  ['class b, a path: sh', '/bin/sh'],
  ['class b, bash with an option', 'bash -s'],
  ['class b, python with a version suffix and a module', 'python3.12 -m tool'],
  ['class b, node', 'node'],
  ['class b, a path: perl', '/usr/bin/perl'],
  ['class b, Rscript in capitals', 'RSCRIPT'],
  ['class b, sh with a word that names nothing in the tree', 'sh x'],
]) {
  test(`${what} (${cmd}) is refused with the list line`, () => {
    const dir = ruleRepo();
    sh(dir, 'config', 'filter.fake.smudge', cmd);
    refuses(dir, PIECE, away(), LISTED);
  });
}

// An interpreter passes the list rule only as exactly two words, the second an absolute path outside the
// work tree by identity (links resolved, other-case and NFD spellings, /System/Volumes/Data count as inside).
const driver = () => {
  const file = path.join(fs.realpathSync(mkTmp('hf3-drv-')), 'drv.js');
  fs.writeFileSync(file, 'process.stdin.pipe(process.stdout);\n');
  return file;
};
for (const [what, make] of [
  ['node and an absolute script outside the tree', (d) => `node ${d}`],
  ['sh and an absolute script outside the tree', (d) => `sh ${d}`],
  ['python3.12 and an absolute script outside the tree', (d) => `python3.12 ${d}`],
]) {
  test(`interpreter pass: ${what} lands`, () => {
    const dir = ruleRepo();
    sh(dir, 'config', 'filter.fake.smudge', make(driver()));
    succeeds(dir, PIECE, away());
  });
}

for (const [what, make] of [
  ['node -e x', () => 'node -e x'],
  ['node -', () => 'node -'],
  ['python3 -m tool', () => 'python3 -m tool'],
  ['sh -s', () => 'sh -s'],
  ['node, an outside script and a third word', (d) => `node ${d} extra`],
  ['sh and %f as the second word', () => 'sh %f'],
  ['env and an outside script (class a, every shape)', (d) => `env ${d}`],
  ['xargs and an outside script (class a, every shape)', (d) => `xargs ${d}`],
]) {
  test(`interpreter narrow: ${what} is refused with the list line`, () => {
    const dir = ruleRepo();
    sh(dir, 'config', 'filter.fake.smudge', make(driver()));
    refuses(dir, PIECE, away(), LISTED);
  });
}

// refused whichever line the order gives: the in-tree line (the word loop sees it) or the list line
const EITHER = /^land: refused: the repository's filter fake (runs \S+, a file in the work tree|starts a shell, an interpreter or a program that only starts another; put the command in an executable file outside the project and name that file)$/;
for (const [what, make] of [
  ['a relative path (resolved against the root: the in-tree line)', () => 'node ./drv.js'],
  ['an absolute path in the tree', (real) => `node ${real}/tools/fmt.py`],
  ['a link outside that points into the tree', (real) => {
    const link = path.join(fs.realpathSync(mkTmp('hf3-lnk-')), 'lnk.py');
    fs.symlinkSync(`${real}/tools/fmt.py`, link);
    return `node ${link}`;
  }],
  ['the other-case spelling of a path in the tree', (real) => `node ${real.toUpperCase()}/tools/fmt.py`],
  ['the /System/Volumes/Data spelling of a path in the tree', (real) => `node /System/Volumes/Data${real}/tools/fmt.py`],
]) {
  test(`interpreter inside: node and ${what} is refused (in-tree line or list line)`, () => {
    const dir = ruleRepo();
    sh(dir, 'config', 'filter.fake.smudge', make(fs.realpathSync(dir)));
    refuses(dir, PIECE, away(), EITHER);
  });
}

// the data-volume spelling of an in-tree script, as a first word and as a later word: the in-tree line
for (const [what, make] of [
  ['as the first word', (real) => `/System/Volumes/Data${real}/tools/fmt.py`],
  ['as a later word', (real) => `cat /System/Volumes/Data${real}/tools/fmt.py`],
]) {
  test(`the /System/Volumes/Data spelling of tools/fmt.py ${what} gets the in-tree line`, () => {
    const dir = ruleRepo();
    sh(dir, 'config', 'filter.fake.smudge', make(fs.realpathSync(dir)));
    refuses(dir, PIECE, away(), IN_TREE);
  });
}

test('sh with a word that names a file in the work tree gets the in-tree line, not the list line', () => {
  const dir = ruleRepo();
  sh(dir, 'config', 'filter.fake.smudge', 'sh tools/fmt.py');
  refuses(dir, PIECE, away(), IN_TREE);
});

test('a later word tools/fmt.py after a harmless first word is a file in the work tree', () => {
  const dir = ruleRepo();
  sh(dir, 'config', 'filter.fake.smudge', 'cat tools/fmt.py');
  refuses(dir, PIECE, away(), IN_TREE);
});

for (const [what, cmd] of [
  ["git-lfs's usual smudge", 'git-lfs smudge -- %f'],
  ['cat', 'cat'],
  ['an absolute program outside the tree', '/bin/cat'],
  ['envsubst as a first word is a PATH lookup, not env', 'envsubst'],
  ['an absolute envsubst is not env', '/usr/bin/envsubst'],
  ['an option with a value is not a NAME= word', 'tool --opt=value'],
  ['git-lfs clean', 'git-lfs clean -- %f'],
  ['a bare tool name', 'nbstripout'],
  ['shfmt is only a prefix of sh', 'shfmt'],
]) {
  test(`control: ${what} (${cmd}) still lands`, () => {
    const dir = ruleRepo();
    sh(dir, 'config', 'filter.fake.smudge', cmd);
    succeeds(dir, PIECE, away());
  });
}

test("a carried global filter whose command is sh gets the list line, with the user's text", () => {
  const dir = ruleRepo();
  const home = mkTmp('hf3-ghome-');
  fs.writeFileSync(path.join(home, '.gitconfig'), '[filter "fake"]\n\tsmudge = sh\n');
  refuses(dir, PIECE, { HOME: home, XDG_CONFIG_HOME: mkTmp('hf3-xdg-') }, /^land: refused: the user's filter fake starts a shell, an interpreter or a program that only starts another; put the command in an executable file outside the project and name that file$/);
});

// ---- the hooks-block line ----

const NEW_LINE = (file) =>
  `${file} has a hooks block that holds the letters env or an escape that could spell them, which Wideawake cannot read safely; put that command in a script listed under hook_scripts: and name the script instead`;
const NOTHING = { list: () => [], read: () => null };
const read = (files) => decls.readDeclarations(overlay(NOTHING, new Map(Object.entries(files))));
const AGENT = '.claude/agents/x.md';
const SKILL = '.claude/skills/x/SKILL.md';
const block = (command) => `hooks:\n  PreToolUse:\n    - hooks:\n        - type: command\n          command: ${command}\n`;
const definition = (file, b) => ({ [file]: `---\nname: x\n${b}---\nbody\n` });

for (const file of [AGENT, SKILL]) {
  for (const [what, command] of [
    ['.venv', '.venv/bin/python a.py'],
    ['printenv', 'printenv'],
  ]) {
    test(`${file}: a hooks block holding ${what} gets the new line`, () => {
      const r = read(definition(file, block(command)));
      assert.ok(r.problems.includes(NEW_LINE(file)), JSON.stringify(r.problems));
      assert.deepEqual(r.commands, []);
    });
  }
}

test('the settings line for a settings env inside a run key is unchanged', () => {
  const settings = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node a.js', env: { T: 'zq-1' } }] }] } });
  const r = read({ '.claude/settings.json': settings });
  assert.ok(r.problems.includes('.claude/settings.json sets env inside what it runs, which cannot be read'), JSON.stringify(r.problems));
  assert.ok(!JSON.stringify(r).includes('zq-'), JSON.stringify(r));
});
