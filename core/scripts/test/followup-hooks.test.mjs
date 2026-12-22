// hooks-path.mjs names what it could not decide. A filter word or a hook link under a
// folder of mode 000 is refused as "cannot be read to decide", not as a configuration or a hooks path that
// cannot be read. Made-up data only; the locked folders are made under $TMPDIR and restored in `finally`.
// Run with `node --import ./core/scripts/test/isolated-home.mjs --test <file>`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkTmp, pieceRepo, refuses, sh, write, makeRepo, row, AGREED, DOC, turn, PRINCIPAL_ANSWER, succeeds, show } from './land-kit.mjs';

const PIECE = ['piece', 'order-form'];
const away = () => ({ HOME: mkTmp('fu-home-'), XDG_CONFIG_HOME: mkTmp('fu-xdg-') });
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const refusedLine = (text) => new RegExp(`^land: refused: ${esc(text)}$`);

// A folder `locked` (mode 000) in a folder made here; the caller restores the mode in `finally`.
function lockedFolder() {
  const locked = path.join(fs.realpathSync(mkTmp('fu-lock-')), 'locked');
  fs.mkdirSync(locked);
  fs.chmodSync(locked, 0o000);
  return locked;
}
const unlock = (locked) => fs.chmodSync(locked, 0o700);

const ruleRepo = () => pieceRepo({ extra: { '.gitattributes': 'big.txt filter=fake\n', 'big.txt': 'big\n' } });

test('a filter whose script lies under a folder that cannot be read is named as unreadable', () => {
  const dir = ruleRepo();
  const locked = lockedFolder();
  try {
    sh(dir, 'config', 'filter.fake.smudge', `cat ${locked}/f.sh`);
    refuses(dir, PIECE, away(), refusedLine(`the repository's filter fake runs ${locked}/f.sh, which cannot be read to decide whether it lies in the work tree`));
  } finally {
    unlock(locked);
  }
});

test('a hook that is a link into a folder that cannot be read is named as unreadable', () => {
  const dir = pieceRepo({});
  const locked = lockedFolder();
  try {
    const hooks = fs.realpathSync(mkTmp('fu-hooks-'));
    fs.symlinkSync(`${locked}/x`, path.join(hooks, 'pre-commit'));
    sh(dir, 'config', 'core.hooksPath', hooks);
    refuses(dir, PIECE, away(), refusedLine('hook pre-commit cannot be read to decide whether what it runs lies in the repository'));
  } finally {
    unlock(locked);
  }
});

test('control: core.hooksPath inside a folder that cannot be read keeps its own line', () => {
  const dir = pieceRepo({});
  const locked = lockedFolder();
  try {
    sh(dir, 'config', 'core.hooksPath', `${locked}/hooks`);
    refuses(dir, PIECE, away(), refusedLine('core.hooksPath cannot be resolved'));
  } finally {
    unlock(locked);
  }
});

test('a filter word whose text lies in the work tree keeps its in-tree line when a part of it cannot be read', () => {
  const dir = ruleRepo();
  const root = fs.realpathSync(dir);
  const locked = path.join(root, 'locked');
  fs.mkdirSync(locked);
  fs.chmodSync(locked, 0o000);
  try {
    sh(dir, 'config', 'filter.fake.smudge', `cat ${locked}/f.sh`);
    refuses(dir, PIECE, away(), refusedLine("the repository's filter fake runs locked/f.sh, a file in the work tree"));
  } finally {
    unlock(locked);
  }
});

// A covered hook, with core.hooksPath spelled through the data volume (/System/Volumes/Data<real>/.githooks): the
// hooks folder is the same folder, so a covered change under words lands. The rig is copied from
// hooks-fixwave.test.mjs: main holds git_hooks: ['.githooks/'], an executable pre-commit that exits 0 and the
// principal's answered turn; the piece rewrites the hook to append to a marker.
const WORDS = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
const LAND_WORDS = `Land order form\n\n${WORDS}`;
const markHook = (marker) => `#!/bin/sh\necho ran >> '${marker}'\nexit 0\n`;

function m1Rig() {
  const marker = path.join(mkTmp('mark-'), 'ran');
  const dir = makeRepo({
    rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })],
    turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: ['.githooks/pre-commit'] })],
    extra: { [DOC]: '# Design\n', '.githooks/pre-commit': '#!/bin/sh\nexit 0\n' },
    yaml: { extra: "git_hooks: ['.githooks/']\n" },
    check: 'exit 0',
  });
  fs.chmodSync(path.join(dir, '.githooks/pre-commit'), 0o755);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'hook mode');
  sh(dir, 'checkout', '-q', '-b', 'piece/order-form');
  write(dir, { 'src/b.txt': 'b\n', '.githooks/pre-commit': markHook(marker) });
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'work');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
  return { dir, marker };
}

test('a covered hook changed by the landing lands when core.hooksPath is spelled through the data volume', (t) => {
  const { dir } = m1Rig();
  const real = fs.realpathSync(dir);
  const spelled = `/System/Volumes/Data${real}/.githooks`;
  try {
    const a = fs.statSync(spelled);
    const b = fs.statSync(path.join(real, '.githooks'));
    if (a.dev !== b.dev || a.ino !== b.ino) throw new Error('not the same folder');
  } catch {
    t.skip('the data-volume prefix does not reach the same folder here');
    return;
  }
  sh(dir, 'config', 'core.hooksPath', spelled);
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS], { HOME: mkTmp('home-'), XDG_CONFIG_HOME: mkTmp('xdg-') });
  assert.match(show(dir, 'HEAD', '.githooks/pre-commit'), /echo ran/);
});

test('the file holds no raw character outside printable ASCII', () => {
  const text = fs.readFileSync(new URL(import.meta.url), 'utf8');
  assert.equal(/[^\x09\x0a\x20-\x7e]/.test(text), false);
});
