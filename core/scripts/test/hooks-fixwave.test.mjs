// A covered hooks folder the landing itself changes (M1). With
// core.hooksPath=.githooks and git_hooks: ['.githooks/'], a change to .githooks/ under covering words
// lands: the hooks now are compared with the final tree for the paths the landing changes, and with
// the snapshot for every other hook. Without words the protected rule refuses before anything runs.
//
// Only `land piece` can carry such a change. prd lands one stream PRD; design lands a PRD row and a
// doc under the specs folder; pages lands only pages; upgrade lands the project file, the rule page,
// the status files, briefs and the notes page. A git_hooks: entry may not overlap the records root,
// the specs or the plans (the loader refuses it), so none of those paths is under one. land outside
// refuses a git_hooks path (ruleOutside), and land install lands only the files init writes, by
// commit-tree, which runs no hook.
// Throwaway repositories and made-up data only; every landing gets a home of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkTmp, sh, write, land, refuses, succeeds, makeRepo, row, AGREED, DOC, turn, PRINCIPAL_ANSWER, porcelain, head, show, lockDir } from './land-kit.mjs';

const WORDS = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
const LAND_WORDS = `Land order form\n\n${WORDS}`;
const HOOKS = "git_hooks: ['.githooks/']\n";
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const refusedLine = (text) => new RegExp(`^land: refused: ${escapeRe(text)}$`);
const PROTECTED_HOOK = refusedLine('.githooks/pre-commit is protected and the commit message carries no Principal-words trailer that covers it');

const ownHome = () => ({ HOME: mkTmp('home-'), XDG_CONFIG_HOME: mkTmp('xdg-') });
const markHook = (marker) => `#!/bin/sh\necho ran >> '${marker}'\nexit 0\n`;

// main: git_hooks: ['.githooks/'], an executable .githooks/pre-commit that exits 0, the principal's
// answered turn, and a check or none (`check` the check's body, or null). The piece branch rewrites
// the hook to append to a marker when `changeHook`, and always adds src/b.txt. core.hooksPath is set
// to .githooks last, so no setup commit runs a hook from it.
function m1Rig({ check, changeHook = true }) {
  const marker = path.join(mkTmp('mark-'), 'ran');
  const dir = makeRepo({
    rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })],
    turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: ['.githooks/pre-commit'] })],
    extra: { [DOC]: '# Design\n', '.githooks/pre-commit': '#!/bin/sh\nexit 0\n' },
    yaml: check === null ? { extra: HOOKS, check: null } : { extra: HOOKS },
    check: check ?? undefined,
  });
  fs.chmodSync(path.join(dir, '.githooks/pre-commit'), 0o755);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'hook mode');
  sh(dir, 'checkout', '-q', '-b', 'piece/order-form');
  write(dir, { 'src/b.txt': 'b\n', ...(changeHook ? { '.githooks/pre-commit': markHook(marker) } : {}) });
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'work');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
  sh(dir, 'config', 'core.hooksPath', '.githooks');
  return { dir, marker };
}

const PASSING = 'exit 0';
const PLANT_ZZ = "printf '#!/bin/sh\\nexit 0\\n' > .githooks/zz-hook\nchmod 755 .githooks/zz-hook";

for (const [label, check] of [['with a check', PASSING], ['no check', null]]) {
  test(`M1 piece, ${label}: a covered change to .githooks/pre-commit lands with words`, () => {
    const { dir } = m1Rig({ check });
    succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS], ownHome());
    assert.match(show(dir, 'HEAD', '.githooks/pre-commit'), /echo ran/);
    assert.match(sh(dir, 'log', '-1', '--format=%B'), /Principal-words: order-form#T1/);
    assert.equal(porcelain(dir), '');
  });

  test(`M1 piece, ${label}: the same change without words is refused before the hook runs`, () => {
    const { dir, marker } = m1Rig({ check });
    refuses(dir, ['piece', 'order-form'], ownHome(), PROTECTED_HOOK);
    assert.equal(fs.existsSync(marker), false, 'the branch hook ran');
  });
}

// m-a: the landing turns the covered hook into a link. What the link resolves to counts too.
// `target` is the link text; `files` are the branch's other files (made executable); `check` as m1Rig.
function linkRig({ check, target, files = {}, mainLink = false }) {
  const dir = makeRepo({
    rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })],
    turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: ['.githooks/pre-commit'] })],
    extra: { [DOC]: '# Design\n', '.githooks/pre-commit': '#!/bin/sh\nexit 0\n' },
    yaml: check === null ? { extra: HOOKS, check: null } : { extra: HOOKS },
    check: check ?? undefined,
  });
  fs.chmodSync(path.join(dir, '.githooks/pre-commit'), 0o755);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'hook mode');
  if (mainLink) {
    // the link is already on main (a landing may not add one); the piece only adds a file
    fs.rmSync(path.join(dir, '.githooks/pre-commit'));
    fs.symlinkSync(target, path.join(dir, '.githooks/pre-commit'));
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'hook link');
  }
  sh(dir, 'checkout', '-q', '-b', 'piece/order-form');
  write(dir, mainLink ? { 'src/b.txt': 'b\n' } : files);
  for (const f of Object.keys(files)) fs.chmodSync(path.join(dir, f), 0o755);
  if (!mainLink) {
    fs.rmSync(path.join(dir, '.githooks/pre-commit'));
    // a regular file in place of the link (no landing may add or change a link into a protected path)
    fs.writeFileSync(path.join(dir, '.githooks/pre-commit'), `#!/bin/sh\n# stands where the link to ${target} stood\nexit 0\n`, { mode: 0o755 });
  }
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'work');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
  sh(dir, 'config', 'core.hooksPath', '.githooks');
  return dir;
}

// tools/run.sh is tracked, so the checkout check (which runs before the hooks check) refuses first; the
// hooks check behind it compares the target with the final tree's blob.
test('m-a: the reviewer\'s row: a covered hook landed as a link to tools/run.sh, which the check then rewrites, is refused', () => {
  const dir = linkRig({ check: "echo '# x' >> tools/run.sh", target: '../tools/run.sh', files: { 'tools/run.sh': '#!/bin/sh\nexit 0\n' } });
  refuses(dir, ['piece', 'order-form', '-m', LAND_WORDS], ownHome(), refusedLine('the check scripts/check changed the checkout'));
});

test('m-a: a covered hook landed as a link to a file outside the work tree, which the check rewrites, is refused', () => {
  const outside = path.join(mkTmp('hook-'), 'run.sh');
  fs.writeFileSync(outside, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const dir = linkRig({ check: `echo '# x' >> '${outside}'`, target: outside, mainLink: true });
  const h = head(dir);
  const r = land(dir, ['piece', 'order-form'], ownHome());
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  const lines = (r.stdout + r.stderr).trim().split('\n');
  assert.match(lines[0], refusedLine('a hook changed during the landing: pre-commit'));
  assert.ok(lines.slice(1).every((l) => l.startsWith('put back: ')), lines.join(' | '));
  assert.equal(head(dir), h, 'HEAD moved');
  assert.equal(fs.existsSync(lockDir(dir)), false, 'lock left behind');
});

test('m-a: a covered hook landed as a link to a tracked tools/run.sh the landing adds, with words and a passing check, lands', () => {
  const dir = linkRig({ check: PASSING, target: '../tools/run.sh', files: { 'tools/run.sh': '#!/bin/sh\nexit 0\n' } });
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS], ownHome());
  assert.equal(porcelain(dir), '');
});

// A hook the check plants, and the landing does not change, is refused, whether or not the landing
// also changes a covered hook under words (and with no words when it does not). The undo names what it
// left and what it put back.
for (const changeHook of [false, true]) {
  test(`M1 piece: a hook the check plants and the landing does not change is refused${changeHook ? ', beside a covered change with words' : ''}`, () => {
    const { dir } = m1Rig({ check: PLANT_ZZ, changeHook });
    const h = head(dir);
    // words only where they cover a change: a trailer that covers nothing is refused by its own rule
    const r = land(dir, changeHook ? ['piece', 'order-form', '-m', LAND_WORDS] : ['piece', 'order-form'], ownHome());
    assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
    const lines = (r.stdout + r.stderr).trim().split('\n');
    const refusals = lines.filter((l) => l.startsWith('land: refused: ') || l.startsWith('land: error: '));
    assert.deepEqual(refusals, ['land: refused: a hook changed during the landing: zz-hook'], lines.join(' | '));
    const rest = lines.filter((l) => !refusals.includes(l));
    assert.ok(rest.every((l) => l === 'land: left untracked: .githooks/zz-hook' || l === 'put back: zz-hook'), lines.join(' | '));
    assert.equal(head(dir), h, 'HEAD moved');
    assert.equal(fs.existsSync(path.join(dir, '.githooks', 'zz-hook')), false, 'the planted hook is gone');
    assert.equal(porcelain(dir), '');
    assert.equal(fs.existsSync(lockDir(dir)), false, 'lock left behind');
  });
}
