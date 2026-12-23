// The rows of upgrade-carry.test.mjs about the project check that runs after the scripts were replaced. A
// file of its own, so that the long rows run side by side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { mkTmp, sh, write, head, lockDir, exclude } from './land-kit.mjs';
import { PROJECT_CHECK, shipped } from './handover-kit.mjs';
import {
  LIMIT, NOTE, inVersion, edits, noted, notedText, quickCommands, pageFor, rig, argv, run, script, landLines, refused,
  lands, assertScripts, oneCommit, signalled, notRunnableStatus, failedCheck,
} from './upgrade-carry-kit.mjs';

// ---- the project check, after the scripts were replaced ----

test('a failing project check after the scripts were replaced puts the old ones back, with their modes', LIMIT, () => {
  const saw = path.join(mkTmp('saw-'), 'land');
  const s = rig({ edit: edits(quickCommands, noted), check: `/bin/cp scripts/land '${saw}'\nexit 1` });
  notRunnableStatus(s);
  refused(s, failedCheck);
  assert.equal(fs.readFileSync(saw, 'utf8'), notedText('land'), 'the check ran over the new scripts');
});

test('a signal in the project check does the same', LIMIT, async (t) => {
  const marker = path.join(mkTmp('saw-'), 'check.pid');
  const s = rig({ edit: edits(quickCommands, noted), check: `/usr/bin/grep -q 'tea stand note' scripts/land && echo $$ > '${marker}'\nexec /bin/sleep 120` });
  notRunnableStatus(s);
  // so that the kit can remove the folder even when the landing left a read-only copy in it
  t.after(() => spawnSync('/bin/chmod', ['-R', 'u+w', s.tmp]));
  await signalled(t, s, marker);
  assert.deepEqual(fs.readdirSync(s.tmp).filter((n) => n.startsWith('land-main-check-')), [], "main's copy of the check is removed");
});

test('a check that could not be started gets no sentence about it', LIMIT, () => {
  const s = rig({ edit: edits(quickCommands, noted) });
  write(s.dir, { [PROJECT_CHECK]: '#!/no/such/shell\n' });
  sh(s.dir, 'commit', '-q', '-m', 'a check with no shell', '--', PROJECT_CHECK);
  refused(s, /^land: refused: the check scripts\/project-check could not be run: ENOENT$/);
});

const NOT_PUT_BACK = /^land: could not put back scripts\/land: EEXIST\b.*; restore it with: git restore scripts\/land$/;

// The landing whose check leaves scripts/.land.new behind: one script cannot be put back.
function leftBehind(ignored) {
  const s = rig({ edit: edits(quickCommands, noted), check: 'echo left > scripts/.land.new\nexit 1' });
  if (ignored) exclude(s.dir, ['scripts/.land.new']);
  const before = head(s.dir);
  const r = run(s);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.equal(landLines(r).includes('land: left untracked: scripts/.land.new'), !ignored, r.stderr);
  const said = landLines(r).filter((l) => l.startsWith('land: could not put back '));
  assert.equal(said.length, 1, r.stderr);
  assert.match(said[0], NOT_PUT_BACK);
  assert.equal(head(s.dir), before);
  // the one that could not be put back is the new one; the other two are the old ones
  assert.equal(fs.readFileSync(path.join(s.dir, 'scripts/land'), 'utf8'), notedText('land'));
  for (const n of ['check', 'status']) assert.equal(fs.readFileSync(path.join(s.dir, 'scripts', n), 'utf8'), shipped(n));
  assert.equal(fs.readFileSync(path.join(s.dir, 'wideawake.yaml'), 'utf8'), s.yaml);
  assert.equal(fs.readFileSync(path.join(s.dir, 'CLAUDE.md'), 'utf8'), pageFor(s.yaml));
  assert.equal(sh(s.dir, 'diff', '--cached'), '');
  assert.equal(fs.existsSync(lockDir(s.dir)), false);
}

test('a .new file made during the check does not stop the rest of the undo', LIMIT, () => {
  leftBehind(false);
});

test('a script that could not be put back is named when the .new file is ignored', LIMIT, () => {
  leftBehind(true);
});

// The new scripts/land has a long block under its first line, longer than the old script: a shell
// still reading the old one, had it been written into, would read on inside the block.
const longLand = (dir) => {
  const file = inVersion(dir, 'handover', 'land');
  const [first, ...rest] = fs.readFileSync(file, 'utf8').split('\n');
  const block = NOTE.repeat(Math.ceil((2 * shipped('land').length) / NOTE.length));
  fs.writeFileSync(file, `${first}\n${block}${rest.join('\n')}`);
};

test('scripts/land itself runs the move that replaces it, and exits 0', LIMIT, () => {
  const s = rig({ old: true, edit: edits(quickCommands, noted, longLand) });
  const before = head(s.dir);
  const r = lands(s, script(s, 'land', argv(s)));
  assert.equal(r.stderr, '');
  oneCommit(s, before);
  assertScripts(s, s.copy);
});
