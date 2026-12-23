// The published 0.1.0's frozen code judges every project's first upgrade, so this tree must stay
// movable-to from it. Each row installs a project with the real 0.1.0 and runs its own scripts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readProject } from '../lib/project.mjs';
import { versionDir } from '../lib/version.mjs';
import { mkTmp, write } from './land-kit.mjs';
import { kitGit, tmpHome, versionCopy } from './install-kit.mjs';
import { frozenProject, ran, run, runScript, today } from './frozen-kit.mjs';
import { logUpgrade } from './sha256-kit.mjs';

// Each row runs several real landings, and one of them may take the whole limit of a command (frozen-kit.mjs).
const LIMIT = { timeout: 1_800_000 };
const BRIEF = 'docs/product/briefs/tea-stand-plan.md';
const HANDOVER = ['land', 'check', 'status'];
const released = (p, ...rel) => path.join(versionDir(p.home, '0.1.0'), 'core', ...rel);

// A plan brief whose one question lets an upgrade's two protected files change.
const planBrief = ({ day, answer = '', state = 'open' }) => `---
brief: tea-stand-plan
kind: plan
stream:
feature:
piece:
state: ${state}
updated: ${day}
---

# The tea stand's plan

## Where this sits
The tea stand's set-up.

## What it is for
Moving the tea stand to the next version.

## Turns

### T1: Should the project move to Wideawake 0.1.1?
- Needs: Marlo
- Options: yes; not yet
- Proposed: yes
- Basis: guess
- If otherwise: the project stays where it is
- Meanwhile: the pieces go on
- Asked: ${day}
- Protected: CLAUDE.md; wideawake.yaml
- Answer:${answer}
`;

function landQuestion(p, day) {
  write(p.repo, { [BRIEF]: planBrief({ day }) });
  return runScript(p, 'land', ['pages', '-m', 'Ask about the next version']);
}

// Lands the question, then leaves the answer and the closed brief uncommitted. Returns the
// upgrade's message file.
function answered(p) {
  const day = today();
  ran(landQuestion(p, day), 'land pages');
  write(p.repo, { [BRIEF]: planBrief({ day, answer: ` Marlo, "yes", ${day}`, state: 'closed' }) });
  const message = path.join(p.tmp, 'upgrade-message.txt');
  fs.writeFileSync(message, `Move to Wideawake 0.1.1\n\nPrincipal-words: tea-stand-plan#T1: "yes" (${day})\n`);
  return message;
}

// This working tree's core as 0.1.1, installed in `home`, and the change log entries that name it.
function nextVersion(p, home, edit) {
  const copy = versionCopy(home, '0.1.1', { edit });
  return { copy, entries: [{ version: '0.1.1', hash: copy.hash }, { version: '0.1.0', hash: p.hash }] };
}

const upgrade = (p, from, message, version = '0.1.1') => ran(runScript(p, 'land', ['upgrade', version, '--from', from, '-F', message]), `land upgrade ${version}`);

function assertMoved(p, hash, version = '0.1.1') {
  const yaml = kitGit(p.repo, 'show', 'main:wideawake.yaml').split('\n');
  assert.ok(yaml.includes(`wideawake: ${version}`), yaml.join('\n'));
  assert.ok(yaml.includes(`core_hash: ${hash}`), yaml.join('\n'));
  logUpgrade(p.repo);
}

test('the released core installs a project, and its own scripts run it', LIMIT, () => {
  const p = frozenProject();
  ran(runScript(p, 'status', ['--check']), 'status --check');
});

test('0.1.0 lands a plan brief with a turn that names protected paths', LIMIT, () => {
  const p = frozenProject();
  const day = today();
  ran(landQuestion(p, day), 'land pages');
  assert.equal(kitGit(p.repo, 'show', `main:${BRIEF}`), planBrief({ day }));
});

test('0.1.0 moves the project to this tree', LIMIT, () => {
  const p = frozenProject();
  const { copy, entries } = nextVersion(p, p.home);
  const message = answered(p);
  upgrade(p, p.clone(entries), message);

  assertMoved(p, copy.hash);
  for (const name of HANDOVER) {
    assert.equal(kitGit(p.repo, 'show', `main:scripts/${name}`), fs.readFileSync(released(p, 'scripts', 'handover', name), 'utf8'), `scripts/${name} is 0.1.0's`);
  }
  ran(runScript(p, 'status', ['--check']), 'status --check after the move');
  ran(runScript(p, 'check', []), 'check after the move');
});

test('from 0.1.0 to a version with the same scripts, one landing is enough', LIMIT, () => {
  const p = frozenProject();
  const { entries } = nextVersion(p, p.home);
  const message = answered(p);
  const from = p.clone(entries);
  upgrade(p, from, message);

  const head = kitGit(p.repo, 'rev-parse', 'HEAD');
  const again = runScript(p, 'land', ['upgrade', '0.1.1', '--from', from, '-F', message]);
  assert.deepEqual([again.status, again.stderr], [1, 'land: refused: the project is on 0.1.1 and holds everything it hands over\n']);
  assert.equal(kitGit(p.repo, 'rev-parse', 'HEAD'), head);
  assert.equal(kitGit(p.repo, 'status', '--porcelain', '-uall'), '');
});

// The second question, for the settle: the three scripts.
const SETTLE_BRIEF = 'docs/product/briefs/tea-stand-settle.md';
const settleBrief = (o) => planBrief(o)
  .replace('brief: tea-stand-plan', 'brief: tea-stand-settle')
  .replace('Should the project move to Wideawake 0.1.1?', 'Take the files Wideawake 0.1.1 hands over?')
  .replace('Protected: CLAUDE.md; wideawake.yaml', 'Protected: scripts/check; scripts/land; scripts/status');

test('from 0.1.0 to a version with a changed script, the second landing settles', LIMIT, () => {
  const p = frozenProject();
  const note = (dir) => {
    for (const name of HANDOVER) fs.appendFileSync(path.join(dir, 'core', 'scripts', 'handover', name), '# a tea stand note\n');
  };
  const { copy, entries } = nextVersion(p, p.home, note);
  const message = answered(p);
  const from = p.clone(entries);
  upgrade(p, from, message);

  const day = today();
  write(p.repo, { [SETTLE_BRIEF]: settleBrief({ day }) });
  ran(runScript(p, 'land', ['pages', '-m', 'Ask about the files of the version']), 'land pages, on 0.1.1');
  write(p.repo, { [SETTLE_BRIEF]: settleBrief({ day, answer: ` Marlo, "yes", ${day}`, state: 'closed' }) });
  fs.writeFileSync(message, `Take the files of 0.1.1\n\nPrincipal-words: tea-stand-settle#T1: "yes" (${day})\n`);
  upgrade(p, from, message);

  for (const name of HANDOVER) {
    assert.equal(kitGit(p.repo, 'show', `main:scripts/${name}`), fs.readFileSync(path.join(copy.dir, 'core', 'scripts', 'handover', name), 'utf8'), `scripts/${name} is 0.1.1's`);
  }
  assert.equal(kitGit(p.repo, 'status', '--porcelain', '-uall'), '');
  ran(runScript(p, 'status', ['--check']), 'status --check after the settle');
});

// A further question, about another move, landed with whatever version the project is on, and then
// answered. Returns the message file of the move.
function asked(p, { name, version, message }) {
  const file = `docs/product/briefs/${name}.md`;
  const brief = (o) => planBrief(o)
    .replace('brief: tea-stand-plan', `brief: ${name}`)
    .replace('Should the project move to Wideawake 0.1.1?', `Should the project move to Wideawake ${version}?`);
  const day = today();
  write(p.repo, { [file]: brief({ day }) });
  ran(runScript(p, 'land', ['pages', '-m', `Ask about ${version}`]), `land pages, about ${version}`);
  write(p.repo, { [file]: brief({ day, answer: ` Marlo, "yes", ${day}`, state: 'closed' }) });
  fs.writeFileSync(message, `Move to Wideawake ${version}\n\nPrincipal-words: ${name}#T1: "yes" (${day})\n`);
}

test('back to the real 0.1.0 and forward again', LIMIT, () => {
  const p = frozenProject();
  const { copy, entries } = nextVersion(p, p.home);
  const message = answered(p);
  const from = p.clone(entries);
  upgrade(p, from, message);
  assertMoved(p, copy.hash);

  asked(p, { name: 'tea-stand-back', version: '0.1.0', message });
  upgrade(p, from, message, '0.1.0');
  assertMoved(p, p.hash, '0.1.0');
  ran(runScript(p, 'status', ['--check']), 'status --check on 0.1.0 again');

  asked(p, { name: 'tea-stand-again', version: '0.1.1', message });
  upgrade(p, from, message);
  assertMoved(p, copy.hash);
  ran(runScript(p, 'status', ['--check']), 'status --check on 0.1.1 again');
  assert.equal(kitGit(p.repo, 'status', '--porcelain', '-uall'), '');
});

test('a clone made from a bundle serves the move', LIMIT, () => {
  const p = frozenProject();
  // built in a home of its own, so that the released fetch is what installs 0.1.1 for the project
  const { copy, entries } = nextVersion(p, tmpHome());
  const upstream = p.clone(entries);
  fs.cpSync(copy.dir, upstream, { recursive: true });
  kitGit(upstream, 'add', '-A');
  kitGit(upstream, 'commit', '-q', '-m', '0.1.1');
  kitGit(upstream, 'tag', 'v0.1.1');
  const dir = mkTmp('bundle-');
  const bundle = path.join(dir, 'release.bundle');
  kitGit(upstream, 'bundle', 'create', bundle, 'HEAD', 'main', 'v0.1.1');
  const cloned = path.join(dir, 'clone');
  kitGit(dir, 'clone', '-q', bundle, cloned);

  const message = answered(p);
  const fetched = ran(run(p, process.execPath, [released(p, 'scripts', 'fetch.mjs'), '0.1.1', '--from', cloned]), 'fetch');
  assert.ok(fetched.stdout.includes(`hash ${copy.hash}\n`), fetched.stdout);
  upgrade(p, cloned, message);
  assertMoved(p, copy.hash);
});

test('a 0.1.0 project file means the same to this tree', LIMIT, () => {
  const p = frozenProject();
  const yaml = kitGit(p.repo, 'show', 'main:wideawake.yaml');
  // the released reader runs in a Node of its own: core loads no code from outside its folder
  const child = path.join(mkTmp('reader-'), 'read.mjs');
  const reader = pathToFileURL(released(p, 'scripts', 'lib', 'project.mjs')).href;
  fs.writeFileSync(child, `import { readProject } from ${JSON.stringify(reader)};\nprocess.stdout.write(JSON.stringify(readProject(process.argv[2])));\n`);
  const was = JSON.parse(ran(run(p, process.execPath, [child, yaml]), 'the released reader').stdout);
  const is = JSON.parse(JSON.stringify(readProject(yaml)));
  assert.deepEqual(was.problems, []);
  assert.deepEqual(is.problems, []);
  assert.ok(Object.keys(was.value).length > 0);
  for (const key of Object.keys(was.value)) assert.deepEqual(is.value[key], was.value[key], key);
});
