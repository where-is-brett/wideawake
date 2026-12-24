// plan-upgrade on a project already on this tree: the move back, and what both commands say about a
// change log that cannot be read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { kitGit } from './install-kit.mjs';
import { run, today } from './frozen-kit.mjs';
import {
  BRIEFS, LIMIT, blocks, checked, install, onThisTree, pinOn, plan, planned, setUp, walk, yamlOf,
} from './upgrade-plan-kit.mjs';

test('a target named as an argument goes back to 0.1.0, and the way up again takes a new name', LIMIT, () => {
  const { p, first } = onThisTree();
  const out = planned(p, '0.1.1', ['0.1.0', '--from', first.from]);
  assert.match(out, /^This landing moves the project from Wideawake 0\.1\.1 to 0\.1\.0, /);
  assert.deepEqual(out.match(/^\| ## \d\S*/gm), ['| ## 0.1.1', '| ## 0.1.0']);
  assert.ok(out.endsWith('\nWideawake 0.1.0 has no plan-upgrade, so there is nothing to run again after the landing.\n'), out);
  walk(p, out);
  assert.equal(pinOn(p), '0.1.0');
  checked(p);
  assert.equal(blocks(planned(p, '0.1.1', ['--from', first.from])).file, `${BRIEFS}/upgrade-0-1-1-2.md`);
});

test('a change log that cannot be read is told by both commands in one line', LIMIT, () => {
  const { p, first } = onThisTree();
  const later = install(p, '0.1.2', { entries: first.entries });
  const behind = p.clone(first.entries);
  const tagOnly = path.join(p.tmp, 'tag-only');
  kitGit(behind, 'tag', 'v0.1.1');
  kitGit(behind, 'clone', '-q', '--depth', '1', '--branch', 'v0.1.1', `file://${behind}`, tagOnly);
  const archive = path.join(p.tmp, 'archive');
  fs.mkdirSync(archive);
  fs.copyFileSync(path.join(behind, 'CHANGELOG.md'), path.join(archive, 'CHANGELOG.md'));
  const message = path.join(p.tmp, 'message.txt');
  fs.writeFileSync(message, `Move\n\nPrincipal-words: upgrade-0-1-2#T1: "yes" (${today()})\n`);
  const lines = [
    [behind, `no change log entry for 0.1.2 on ${behind}'s main; bring the clone up to date: git -C ${behind} pull --ff-only --tags`],
    [tagOnly, `${tagOnly} has no main to read the change log from; use a full clone, or a clone of the release's bundle`],
    [archive, `${archive} has no main to read the change log from; use a full clone, or a clone of the release's bundle`],
  ];
  for (const [from, line] of lines) {
    const asked = plan(p, '0.1.1', ['0.1.2', '--from', from]);
    assert.deepEqual([asked.status, asked.stdout, asked.stderr], [1, '', `plan-upgrade: refused: ${line}\n`]);
    const landing = run(p, path.join(p.repo, 'scripts', 'land'), ['upgrade', '0.1.2', '--from', from, '-F', message]);
    assert.deepEqual([landing.status, landing.stderr], [1, `land: refused: ${line}\n`]);
  }
  // and from this version, a check at a script's path gets no question either
  setUp(p, { 'wideawake.yaml': `${yamlOf(p).replace(/^check: .*\n/m, '')}check: scripts/check\n` });
  const own = plan(p, '0.1.1', ['0.1.2', '--from', later.from]);
  assert.deepEqual([own.status, own.stdout], [1, '']);
  assert.match(own.stderr, /^plan-upgrade: refused: wideawake\.yaml says "check: scripts\/check", and the move writes that file/);
});
