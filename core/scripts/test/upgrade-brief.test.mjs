// The fixed brief that asks a move, and what counts as a yes to it. The released 0.1.0 judges the
// first move, so it must read the brief as this tree does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { asksAMove, isYes, moveBrief } from '../lib/move-brief.mjs';
import { readProject } from '../lib/project.mjs';
import { readBrief, recordsContext } from '../lib/records.mjs';
import { versionDir } from '../lib/version.mjs';
import { mkTmp } from './land-kit.mjs';
import { kitGit } from './install-kit.mjs';
import { frozenProject, ran, run } from './frozen-kit.mjs';

// The released rows install a project first, with real processes (frozen-kit.mjs).
const LIMIT = { timeout: 1_800_000 };

const HASH = 'sha256:' + 'ab'.repeat(32);
const VERSION_MOVE = {
  move: 'version', cur: '0.1.0', to: '0.2.0', hash: HASH, protectedPaths: ['CLAUDE.md', 'wideawake.yaml'],
  name: 'upgrade-0-2-0', asked: '2026-12-01', updated: '2026-12-01', principal: 'Marlo',
};
const SETTLE = {
  move: 'settle', cur: '0.2.0', hash: HASH, protectedPaths: ['scripts/check', 'scripts/land', 'scripts/status'],
  name: 'settle-0-2-0', asked: '2026-12-03', updated: '2026-12-04', principal: 'Marlo',
};

const VERSION_TEXT = `---
brief: upgrade-0-2-0
kind: plan
stream:
feature:
piece:
state: open
updated: 2026-12-01
---
# Move this project from Wideawake 0.1.0 to 0.2.0?

## Where this sits
Between pieces.

## What it is for
It changes the Wideawake files that judge this project's landings. Read the change log entry first.

## Turns

### T1: Move this project from Wideawake 0.1.0 to 0.2.0?
- Needs: Marlo
- Options: yes; no
- Proposed: yes
- Basis: sourced: change log entry 0.2.0, ${HASH}
- If otherwise: the project stays as it is
- Meanwhile: work goes on as it is
- Asked: 2026-12-01
- Protected: CLAUDE.md; wideawake.yaml
- Answer:
`;

const SETTLE_TEXT = `---
brief: settle-0-2-0
kind: plan
stream:
feature:
piece:
state: open
updated: 2026-12-04
---
# Take the files Wideawake 0.2.0 hands over?

## Where this sits
Between pieces.

## What it is for
It changes the Wideawake files that judge this project's landings. Read the change log entry first.

## Turns

### T1: Take the files Wideawake 0.2.0 hands over?
- Needs: Marlo
- Options: yes; no
- Proposed: yes
- Basis: sourced: change log entry 0.2.0, ${HASH}
- If otherwise: the project stays as it is
- Meanwhile: work goes on as it is
- Asked: 2026-12-03
- Protected: scripts/check; scripts/land; scripts/status
- Answer:
`;

test('a version move is the fixed text', () => {
  assert.equal(moveBrief(VERSION_MOVE), VERSION_TEXT);
});

test('a settle has its own question, title and basis', () => {
  assert.equal(moveBrief(SETTLE), SETTLE_TEXT);
});

test('the protected paths stand in byte order, whatever order they are given in', () => {
  const text = moveBrief({ ...VERSION_MOVE, protectedPaths: ['wideawake.yaml', 'apps/tea.md', 'CLAUDE.md'] });
  assert.ok(text.includes('\n- Protected: CLAUDE.md; apps/tea.md; wideawake.yaml\n'), text);
});

test('an answer and a closed state change only their own lines', () => {
  const text = moveBrief({ ...VERSION_MOVE, answer: 'Marlo, "yes", 2026-12-02', state: 'closed', updated: '2026-12-02' });
  assert.equal(text, VERSION_TEXT
    .replace('state: open', 'state: closed')
    .replace('updated: 2026-12-01', 'updated: 2026-12-02')
    .replace('- Answer:\n', '- Answer: Marlo, "yes", 2026-12-02\n'));
});

// The released project made once: its project file names Marlo, and its installed 0.1.0 reads.
let installed;
function released() {
  installed ??= frozenProject();
  return installed;
}

const briefFile = (name) => `docs/product/briefs/${name}.md`;

function readHere(yaml, name, text) {
  return readBrief(text, briefFile(name), recordsContext(readProject(yaml).value));
}

// The released reader runs in a Node of its own: core loads no code from outside its folder.
function readReleased(p, yaml, name, text) {
  const dir = mkTmp('reader-');
  const child = path.join(dir, 'read.mjs');
  const lib = (file) => pathToFileURL(path.join(versionDir(p.home, '0.1.0'), 'core', 'scripts', 'lib', file)).href;
  fs.writeFileSync(child, [
    `import { readProject } from ${JSON.stringify(lib('project.mjs'))};`,
    `import { readBrief, recordsContext } from ${JSON.stringify(lib('records.mjs'))};`,
    'const [yaml, file, text] = process.argv.slice(2);',
    'process.stdout.write(JSON.stringify(readBrief(text, file, recordsContext(readProject(yaml).value))));',
    '',
  ].join('\n'));
  return JSON.parse(ran(run(p, process.execPath, [child, yaml, briefFile(name), text]), 'the released reader').stdout);
}

function assertReads(read, o) {
  const open = read(o.name, moveBrief(o));
  assert.deepEqual(open.problems, []);
  assert.equal(open.value.turns.length, 1);
  const [turn] = open.value.turns;
  assert.ok(asksAMove(turn.question), turn.question);
  assert.deepEqual([turn.needs, turn.options, turn.proposed], ['Marlo', 'yes; no', 'yes']);
  assert.deepEqual(turn.protectedPaths, o.protectedPaths);
  assert.deepEqual(turn.answer, { kind: 'none' });

  const closed = read(o.name, moveBrief({ ...o, answer: 'Marlo, "yes", 2026-12-05', state: 'closed', updated: '2026-12-05' }));
  assert.deepEqual(closed.problems, []);
  assert.deepEqual(closed.value.turns[0].answer, { kind: 'principal', quote: 'yes', date: '2026-12-05' });
  assert.ok(isYes(closed.value.turns[0].answer.quote));
}

for (const [what, o] of [['a version move', VERSION_MOVE], ['a settle', SETTLE]]) {
  test(`this tree reads ${what} with no problem`, LIMIT, () => {
    const p = released();
    const yaml = kitGit(p.repo, 'show', 'main:wideawake.yaml');
    assertReads((name, text) => readHere(yaml, name, text), o);
  });

  test(`the released 0.1.0 reads ${what} with no problem`, LIMIT, () => {
    const p = released();
    const yaml = kitGit(p.repo, 'show', 'main:wideawake.yaml');
    assertReads((name, text) => readReleased(p, yaml, name, text), o);
  });
}

test('yes, in any case and with or without a full stop, is a yes', () => {
  for (const quote of ['yes', 'Yes', 'YES.']) assert.equal(isYes(quote), true, JSON.stringify(quote));
});

test('any other words are not a yes', () => {
  for (const quote of ['yes, but not until Monday', 'Yes please', 'no', 'yes!', '', ' yes', 'yes ', 'yes\n']) {
    assert.equal(isYes(quote), false, JSON.stringify(quote));
  }
});

test('each of the three questions asks a move, in any case', () => {
  const questions = [
    'Move this project from Wideawake 0.1.0 to 0.2.0?',
    'Take the files Wideawake 0.2.0 hands over?',
    "Run Wideawake 0.2.0 from the administrator's folder?",
  ];
  for (const q of questions) {
    assert.equal(asksAMove(q), true, q);
    assert.equal(asksAMove(q.toUpperCase()), true, q.toUpperCase());
  }
});

test('a question asks a move by how it starts, at any version', () => {
  assert.equal(asksAMove('Take the files Wideawake 1.12.30 hands over?'), true);
  assert.equal(asksAMove('Shall we move this project from Wideawake 0.1.0 to 0.2.0?'), false);
});

test('a question with no version number in its place asks no move', () => {
  for (const q of [
    'Run Wideawake on the shop laptop too?',
    'Take the files Wideawake hands over?',
    'Move this project from Wideawake to another tool?',
  ]) {
    assert.equal(asksAMove(q), false, q);
  }
});

test('a question that reads as one of the three asks a move, however it is typed', () => {
  const questions = [
    'Move this project from Wideawake 0.1.0 to 0.2.0?',
    'Take the files Wideawake 0.2.0 hands over?',
    "Run Wideawake 0.2.0 from the administrator's folder?",
  ];
  const typed = {
    'a double space': (q) => q.replace(' ', '  '),
    'a no-break space': (q) => q.replace(' ', '\u00a0'),
    'a zero-width space': (q) => q.replace('Wideawake', (name) => `${name.slice(0, 4)}\u200b${name.slice(4)}`),
    'a letter that shows nothing': (q) => q.replace('Wideawake', (name) => `${name.slice(0, 4)}\u3164${name.slice(4)}`),
    'a full-width digit': (q) => q.replace('0', '\uff10'),
    'bold marks': (q) => `**${q}**`,
    'backticks': (q) => `\`${q}\``,
    'a leading quotation mark': (q) => `"${q}"`,
    'a v before the version': (q) => q.replace('Wideawake ', 'Wideawake v'),
    'a v and a dot before the version': (q) => q.replace('Wideawake ', 'Wideawake v. '),
    'three dots before the version': (q) => q.replace('Wideawake ', 'Wideawake ... '),
    'two dots in the version': (q) => q.replace('.', '..'),
    'spaces in the version': (q) => q.replace('.', ' . '),
    'a dot before the question': (q) => `. ${q}`,
  };
  for (const [what, type] of Object.entries(typed)) {
    for (const q of questions) {
      assert.notEqual(type(q), q, what);
      assert.equal(asksAMove(type(q)), true, `${what}: ${JSON.stringify(type(q))}`);
    }
  }
});

test('a move that is neither a version nor a settle, or a version move to nowhere, is not written', () => {
  assert.throws(() => moveBrief({ ...VERSION_MOVE, move: 'system' }), /move "system"/);
  assert.throws(() => moveBrief({ ...VERSION_MOVE, to: undefined }), /needs the version it moves to/);
});
