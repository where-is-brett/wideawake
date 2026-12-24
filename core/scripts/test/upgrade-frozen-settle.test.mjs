// The rows of upgrade-frozen.test.mjs about a version with a changed script, which a second landing
// settles, and about a move served from a bundle. A file of its own, so that the long rows run side by
// side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkTmp, write } from './land-kit.mjs';
import { kitGit, tmpHome } from './install-kit.mjs';
import { frozenProject, ran, run, runScript, today } from './frozen-kit.mjs';
import { LIMIT, HANDOVER, released, answered, nextVersion, upgrade, assertMoved } from './upgrade-frozen-kit.mjs';
import { briefPath } from './move-kit.mjs';
import { moveBrief } from '../lib/move-brief.mjs';

// The second question, for the settle: the three scripts.
const SETTLE_BRIEF = briefPath('tea-stand-settle');
const settleBrief = ({ day, ...rest }) => moveBrief({
  move: 'settle', cur: '0.1.1', protectedPaths: HANDOVER.map((name) => `scripts/${name}`),
  name: 'tea-stand-settle', principal: 'Marlo', asked: day, updated: day, ...rest,
});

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
  write(p.repo, { [SETTLE_BRIEF]: settleBrief({ day, hash: copy.hash }) });
  ran(runScript(p, 'land', ['pages', '-m', 'Ask about the files of the version']), 'land pages, on 0.1.1');
  write(p.repo, { [SETTLE_BRIEF]: settleBrief({ day, hash: copy.hash, answer: `Marlo, "yes", ${day}`, state: 'closed' }) });
  fs.writeFileSync(message, `Take the files of 0.1.1\n\nPrincipal-words: tea-stand-settle#T1: "yes" (${day})\n`);
  upgrade(p, from, message);

  for (const name of HANDOVER) {
    assert.equal(kitGit(p.repo, 'show', `main:scripts/${name}`), fs.readFileSync(path.join(copy.dir, 'core', 'scripts', 'handover', name), 'utf8'), `scripts/${name} is 0.1.1's`);
  }
  assert.equal(kitGit(p.repo, 'status', '--porcelain', '-uall'), '');
  ran(runScript(p, 'status', ['--check']), 'status --check after the settle');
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
