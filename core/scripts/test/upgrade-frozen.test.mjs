// The published 0.1.0's frozen code judges every project's first upgrade, so this tree must stay
// movable-to from it. Each row installs a project with the real 0.1.0 and runs its own scripts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readProject } from '../lib/project.mjs';
import { mkTmp } from './land-kit.mjs';
import { kitGit } from './install-kit.mjs';
import { frozenProject, ran, run, runScript, today } from './frozen-kit.mjs';
import {
  LIMIT, BRIEF, HANDOVER, released, planBrief, landQuestion, answered, nextVersion, upgrade, assertMoved,
} from './upgrade-frozen-kit.mjs';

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
