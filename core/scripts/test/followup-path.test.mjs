// The identity test answers three ways (placeByIdentity: inside / outside / unknown), a PATH
// entry with a .. part is dropped before any walk, and land and check print one line per reason a PATH folder is
// dropped (inside the project, a .. part, cannot be read to decide). Made-up data only. Run with
// `node --import ./core/scripts/test/isolated-home.mjs --test <file>`.
// The helpers are reached as tree.<name> inside each row, so a missing export fails that row only. Helpers below
// are copied from hostile-fix-3-path.test.mjs, never imported from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as tree from '../lib/tree.mjs';
import { CORE_CLI, mkTmp, pieceRepo, sh, write, makeRepo, row, AGREED, DOC } from './land-kit.mjs';
import { tmpHome, versionCopy, projectRepo, initAnswers } from './install-kit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHECK_CLI = path.join(here, '..', 'check.mjs');
const PIECE = ['piece', 'order-form'];
const D = path.delimiter;
const away = () => ({ HOME: mkTmp('fu-home-'), XDG_CONFIG_HOME: mkTmp('fu-xdg-') });
const marked = () => path.join(mkTmp('fu-mark-'), 'ran');
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter((l) => l !== '') : []);
const same = (a, b) => {
  try {
    const x = fs.statSync(a);
    const y = fs.statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
};

// The real git, found on the test process's own PATH (never on a folder of a throwaway repository).
const GIT_DIR = (() => {
  for (const e of String(process.env.PATH).split(D)) {
    if (!path.isAbsolute(e)) continue;
    try {
      fs.accessSync(path.join(e, 'git'), fs.constants.X_OK);
      return e;
    } catch {}
  }
  throw new Error('no git on PATH');
})();
const BASE = [GIT_DIR, '/usr/bin', '/bin'];
const runCli = (script, cwd, args, entries) =>
  spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env: { ...tree.cleanEnvCarryingNothing(), ...away(), PATH: entries.join(D) }, timeout: 120_000 });
const realOf = (dir) => fs.realpathSync(dir);
const pathLines = (r) => r.stderr.split('\n').filter((l) => l.includes('PATH folders'));
const TAIL = 'a tool found only through them must be named by its path';
const insideLine = (who, list) => `${who}: these PATH folders are inside the project and are not used: ${list.join(', ')}; ${TAIL}`;
const dotdotLine = (who, list) => `${who}: these PATH folders hold a .. part and are not used: ${list.join(', ')}; ${TAIL}`;
const unreadLine = (who, list) => `${who}: these PATH folders cannot be read to decide whether they lie in the project and are not used: ${list.join(', ')}; ${TAIL}`;

// A folder `locked` (mode 000) holding `bin`; the caller restores the mode in `finally`.
function lockedFolder() {
  const locked = path.join(fs.realpathSync(mkTmp('fu-lock-')), 'locked');
  fs.mkdirSync(path.join(locked, 'bin'), { recursive: true });
  fs.chmodSync(locked, 0o000);
  return locked;
}
const unlock = (locked) => fs.chmodSync(locked, 0o700);

// ---- placeByIdentity, the unit rows ----

test('placeByIdentity: the root itself is inside, with an empty rel', () => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  assert.deepEqual(tree.placeByIdentity(root, root), { where: 'inside', rel: '' });
});

test('placeByIdentity: an existing folder under the root is inside, with its rel', () => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
  assert.deepEqual(tree.placeByIdentity(root, path.join(root, 'a', 'b')), { where: 'inside', rel: 'a/b' });
});

test('placeByIdentity: a folder outside the root is outside', () => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  const out = fs.realpathSync(mkTmp('fu-out-'));
  assert.deepEqual(tree.placeByIdentity(root, out), { where: 'outside' });
});

test('placeByIdentity: a folder under a parent of mode 000 cannot be decided: unknown', () => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  const locked = lockedFolder();
  try {
    assert.deepEqual(tree.placeByIdentity(root, path.join(locked, 'bin')), { where: 'unknown' });
  } finally {
    unlock(locked);
  }
});

test('placeByIdentity: an outside link whose target has a .. after a missing part, followed by /bin, is unknown', () => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  const out = fs.realpathSync(mkTmp('fu-out-'));
  fs.symlinkSync(`${root}/missing/../../x`, path.join(out, 'l'));
  assert.deepEqual(tree.placeByIdentity(root, path.join(out, 'l', 'bin')), { where: 'unknown' });
});

test('placeByIdentity: the data-volume spelling of a folder under the root is inside, with its rel', (t) => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  fs.mkdirSync(path.join(root, 'a'));
  const alt = `/System/Volumes/Data${path.join(root, 'a')}`;
  if (!same(path.join(root, 'a'), alt)) {
    t.skip('the data-volume prefix does not reach the same folder here');
    return;
  }
  assert.deepEqual(tree.placeByIdentity(root, alt), { where: 'inside', rel: 'a' });
});

// ---- narrowPath, the unit rows ----

test('narrowPath: entries with a .. part, and one that cannot be decided, are dropped; only the plain outside entry stays', () => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  const out = fs.realpathSync(mkTmp('fu-out-'));
  fs.symlinkSync(`${root}/missing/../../x`, path.join(out, 'l'));
  const entries = [`${out}/x/../bin`, `${root}/missing/../../x`, path.join(out, 'l', 'bin'), out];
  assert.equal(tree.narrowPath(root, entries.join(D)), out);
});

test('narrowPath: an outside entry spelled with ./ or // is kept as written', () => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  const out = fs.realpathSync(mkTmp('fu-out-'));
  fs.mkdirSync(path.join(out, 'bin'));
  const value = [`${out}/./bin`, `${out}//bin`].join(D);
  assert.equal(tree.narrowPath(root, value), value);
});

// ---- the reader's landing: a .. part that a branch's link would bend back into the project ----

test('landing: PATH holds <root>/vendor/../../fu-tools, the branch adds vendor -> a/b and an executable fu-tools/bash: it lands, the marker stays empty, one .. line is printed', () => {
  const marker = marked();
  const dir = pieceRepo({ extra: { 'scripts/check': '#!/usr/bin/env bash\nexit 0\n' }, tail: [] });
  const real = realOf(dir);
  sh(dir, 'checkout', '-q', 'piece/order-form');
  write(dir, { 'a/b/.keep': '', 'fu-tools/bash': `#!/bin/sh\necho ran >> '${marker}'\nexit 0\n` });
  fs.chmodSync(path.join(dir, 'fu-tools/bash'), 0o755);
  fs.symlinkSync('a/b', path.join(dir, 'vendor'));
  sh(dir, 'add', 'a/b/.keep', 'fu-tools/bash', 'vendor');
  sh(dir, 'commit', '-q', '-m', 'tools and a link');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
  const entry = `${real}/vendor/../../fu-tools`;
  const r = runCli(CORE_CLI, real, PIECE, [entry, ...BASE]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(lines(marker), [], 'the branch\'s fu-tools/bash ran');
  assert.deepEqual(pathLines(r), [dotdotLine('land', [entry])], r.stderr);
});

// ---- an entry under a folder that cannot be read ----

test('landing: PATH [<locked>/bin, ...base] prints, as its only PATH line, the cannot-be-read line, and lands', () => {
  const dir = pieceRepo({});
  const locked = lockedFolder();
  try {
    const entry = path.join(locked, 'bin');
    const r = runCli(CORE_CLI, realOf(dir), PIECE, [entry, ...BASE]);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.deepEqual(pathLines(r), [unreadLine('land', [entry])], r.stderr);
  } finally {
    unlock(locked);
  }
});

test('check: PATH [<locked>/bin, ...base] prints, as its only PATH line, the cannot-be-read line', () => {
  const dir = makeRepo();
  const locked = lockedFolder();
  try {
    const entry = path.join(locked, 'bin');
    const r = runCli(CHECK_CLI, realOf(dir), [], [entry, ...BASE]);
    assert.deepEqual(pathLines(r), [unreadLine('check', [entry])], r.stderr);
  } finally {
    unlock(locked);
  }
});

// ---- all three lines at once, in order ----

test('landing: an inside entry, a .. entry and an unreadable entry give exactly three lines: inside, .., cannot be read', () => {
  const dir = pieceRepo({});
  const real = realOf(dir);
  const out = fs.realpathSync(mkTmp('fu-out-'));
  const locked = lockedFolder();
  try {
    const inside = path.join(real, 'bin');
    const dotdot = `${out}/x/../bin`;
    const unread = path.join(locked, 'bin');
    const r = runCli(CORE_CLI, real, PIECE, [inside, dotdot, unread, ...BASE]);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.deepEqual(pathLines(r), [insideLine('land', [inside]), dotdotLine('land', [dotdot]), unreadLine('land', [unread])], r.stderr);
  } finally {
    unlock(locked);
  }
});

test('check: an inside entry, a .. entry and an unreadable entry give exactly three lines: inside, .., cannot be read', () => {
  const dir = makeRepo();
  const real = realOf(dir);
  const out = fs.realpathSync(mkTmp('fu-out-'));
  const locked = lockedFolder();
  try {
    const inside = path.join(real, 'bin');
    const dotdot = `${out}/x/../bin`;
    const unread = path.join(locked, 'bin');
    const r = runCli(CHECK_CLI, real, [], [inside, dotdot, unread, ...BASE]);
    assert.deepEqual(pathLines(r), [insideLine('check', [inside]), dotdotLine('check', [dotdot]), unreadLine('check', [unread])], r.stderr);
  } finally {
    unlock(locked);
  }
});

// ---- control ----

test('control: a PATH whose only dropped entry holds a .. part prints one line and the landing lands', () => {
  const dir = pieceRepo({});
  const out = fs.realpathSync(mkTmp('fu-out-'));
  const dotdot = `${out}/x/../bin`;
  const r = runCli(CORE_CLI, realOf(dir), PIECE, [dotdot, ...BASE]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(pathLines(r), [dotdotLine('land', [dotdot])], r.stderr);
});

// ---- the check's PATH is narrowed when it starts ----

test('runFile: a folder inside the project on PATH does not supply the program a #!/usr/bin/env check names', async () => {
  const { runFile } = await import('../lib/project-check.mjs');
  const r = fs.realpathSync(mkTmp('fu-run-'));
  const marker = marked();
  fs.mkdirSync(path.join(r, 'bin'));
  fs.writeFileSync(path.join(r, 'bin', 'bash'), `#!/bin/sh\necho ran >> '${marker}'\nexit 0\n`);
  fs.chmodSync(path.join(r, 'bin', 'bash'), 0o755);
  fs.writeFileSync(path.join(r, 'check'), '#!/usr/bin/env bash\nexit 0\n');
  fs.chmodSync(path.join(r, 'check'), 0o755);
  const was = process.env.PATH;
  try {
    process.env.PATH = [path.join(r, 'bin'), ...BASE].join(D);
    const result = await runFile(r, path.join(r, 'check'), {});
    assert.deepEqual(result, { code: 0 });
    assert.deepEqual(lines(marker), [], 'the project\'s bin/bash ran');
  } finally {
    process.env.PATH = was;
  }
});

test('narrowAgain: a PATH holding a folder inside the root is set to the outside entries only', () => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  const out = fs.realpathSync(mkTmp('fu-out-'));
  fs.mkdirSync(path.join(root, 'bin'));
  const was = process.env.PATH;
  try {
    process.env.PATH = [path.join(root, 'bin'), out].join(D);
    tree.narrowAgain(root);
    assert.equal(process.env.PATH, out);
  } finally {
    process.env.PATH = was;
  }
});

// ---- a path whose own text lies under the root is inside even when it cannot be walked ----

// A folder `lin` (mode 000) holding `bin`, inside `root`; the caller restores the mode in `finally`.
function lockedInside(root) {
  const lin = path.join(root, 'lin');
  fs.mkdirSync(path.join(lin, 'bin'), { recursive: true });
  fs.chmodSync(lin, 0o000);
  return lin;
}

test('placeByIdentity: <root>/lin/bin with lin at mode 000 is inside, with rel lin/bin', () => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  const lin = lockedInside(root);
  try {
    assert.deepEqual(tree.placeByIdentity(root, path.join(lin, 'bin')), { where: 'inside', rel: 'lin/bin' });
  } finally {
    unlock(lin);
  }
});

test('relByIdentity: <root>/lin/bin with lin at mode 000 gives lin/bin', () => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  const lin = lockedInside(root);
  try {
    assert.equal(tree.relByIdentity(root, path.join(lin, 'bin')), 'lin/bin');
  } finally {
    unlock(lin);
  }
});

test('relByIdentity: an outside link with a .. after a missing part, followed by /bin, gives the followed text, not null', () => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  const out = fs.realpathSync(mkTmp('fu-out-'));
  fs.symlinkSync(`${root}/missing/../../x`, path.join(out, 'l'));
  const entry = path.join(out, 'l', 'bin');
  assert.equal(tree.relByIdentity(root, entry), entry);
});

test('landing: PATH [<root>/lin/bin, ...base] with lin at mode 000 prints the inside line for it, not the cannot-be-read line', () => {
  const dir = pieceRepo({});
  const real = realOf(dir);
  const lin = lockedInside(real);
  try {
    const entry = path.join(lin, 'bin');
    const r = runCli(CORE_CLI, real, PIECE, [entry, ...BASE]);
    assert.deepEqual(pathLines(r), [insideLine('land', [entry])], r.stderr);
  } finally {
    unlock(lin);
  }
});

// The case only the narrowing after the merge catches: the entry is outside the project when the landing starts
// (on main sub is a link to the one-deep folder c, so <root>/sub/../../<out> is a sibling of the project), and
// inside it once the branch points sub at a/b (<root>/sub/../../<out> is then <root>/<out>, where the branch put
// an executable bash). A folder cannot be replaced by a link in a landing (the merge refuses to overwrite it), so
// sub is a link on main too.
test('landing: PATH [<u>/l, ...base] with l -> <root>/sub/../../<out>, the branch repoints sub from c to a/b and adds <out>/bash: it lands, the marker stays empty', () => {
  const marker = marked();
  const dir = makeRepo({
    rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })],
    extra: { [DOC]: '# Design\n', 'scripts/check': '#!/usr/bin/env bash\nexit 0\n', 'c/.keep': '' },
  });
  fs.symlinkSync('c', path.join(dir, 'sub'));
  sh(dir, 'add', 'sub');
  sh(dir, 'commit', '-q', '-m', 'sub is a link to c');
  const real = realOf(dir);
  const outName = path.basename(mkTmp('fu-after-'));
  const outside = path.join(path.dirname(real), outName);
  const u = fs.realpathSync(mkTmp('fu-u-'));
  fs.symlinkSync(`${real}/sub/../../${outName}`, path.join(u, 'l'));
  assert.ok(same(path.join(u, 'l'), outside), 'the link does not reach the sibling folder while sub points at c');
  sh(dir, 'checkout', '-q', '-b', 'piece/order-form');
  write(dir, { 'a/b/.keep': '', 'src/b.txt': 'b\n', [`${outName}/bash`]: `#!/bin/sh\necho ran >> '${marker}'\nexit 0\n` });
  fs.chmodSync(path.join(dir, outName, 'bash'), 0o755);
  fs.rmSync(path.join(dir, 'sub'));
  fs.symlinkSync('a/b', path.join(dir, 'sub'));
  sh(dir, 'add', 'a/b/.keep', 'src/b.txt', `${outName}/bash`, 'sub');
  sh(dir, 'commit', '-q', '-m', 'sub points at a/b, and a program');
  assert.ok(same(path.join(u, 'l'), path.join(real, outName)), 'the link does not reach the project once sub points at a/b');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
  assert.ok(same(path.join(u, 'l'), outside), 'the link does not reach the sibling folder on main');
  const r = runCli(CORE_CLI, real, PIECE, [path.join(u, 'l'), ...BASE]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(lines(marker), [], 'the branch\'s bash ran');
});

// init has no spawn that reads the unnarrowed PATH, so this pins the narrowing itself: after run, the
// test process's own PATH holds no entry inside the project.
test('init: run narrows its own PATH, so no entry inside the project is left on it', async () => {
  const { run } = await import('../init.mjs');
  const home = tmpHome();
  const copy = versionCopy(home, '0.1.0');
  const repo = projectRepo({});
  const inside = path.join(fs.realpathSync(repo), 'bin');
  fs.mkdirSync(inside);
  const was = process.env.PATH;
  try {
    process.env.PATH = [inside, ...BASE].join(D);
    const code = await run(initAnswers(), { cwd: repo, home, versionRoot: copy.dir });
    assert.equal(code, 0);
    assert.equal(process.env.PATH.split(D).includes(inside), false, process.env.PATH);
  } finally {
    process.env.PATH = was;
  }
});

test('narrowPath: a value that keeps no entry becomes /usr/bin:/bin, never the empty string', () => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  fs.mkdirSync(path.join(root, 'bin'));
  assert.equal(tree.narrowPath(root, [path.join(root, 'bin'), '.', ''].join(D)), '/usr/bin:/bin');
});

test('runEnv: a PATH that keeps no entry becomes /usr/bin:/bin', () => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  fs.mkdirSync(path.join(root, 'bin'));
  const was = process.env.PATH;
  try {
    process.env.PATH = [path.join(root, 'bin'), '.', ''].join(D);
    assert.equal(tree.runEnv(root).PATH, '/usr/bin:/bin');
  } finally {
    process.env.PATH = was;
  }
});

// A PATH that was already the empty string is searched as the current folder too: no environment gets it.
function withEmptyPath(fn) {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  const was = process.env.PATH;
  try {
    process.env.PATH = '';
    fn(root);
  } finally {
    process.env.PATH = was;
  }
}

test('runEnv: a PATH that is already the empty string becomes /usr/bin:/bin', () => {
  withEmptyPath((root) => {
    assert.equal(tree.runEnv(root).PATH, '/usr/bin:/bin');
  });
});

test('narrowAgain: a PATH that is already the empty string is set to /usr/bin:/bin', () => {
  withEmptyPath((root) => {
    tree.narrowAgain(root);
    assert.equal(process.env.PATH, '/usr/bin:/bin');
  });
});

test('narrowToTopLines: a started PATH that is the empty string is set to /usr/bin:/bin', () => {
  withEmptyPath((root) => {
    tree.narrowToTopLines('check', root, '');
    assert.equal(process.env.PATH, '/usr/bin:/bin');
  });
});

test('runEnv with no root: a PATH that is the empty string becomes /usr/bin:/bin', () => {
  withEmptyPath(() => {
    assert.equal(tree.runEnv().PATH, '/usr/bin:/bin');
  });
});

test('cleanEnvCarryingNothing: a PATH that is the empty string becomes /usr/bin:/bin', () => {
  withEmptyPath(() => {
    assert.equal(tree.cleanEnvCarryingNothing().PATH, '/usr/bin:/bin');
  });
});

test('control: runEnv with no root passes a non-empty PATH on unchanged', () => {
  const was = process.env.PATH;
  const value = ['.', '', '/usr/bin'].join(D);
  try {
    process.env.PATH = value;
    assert.equal(tree.runEnv().PATH, value);
  } finally {
    process.env.PATH = was;
  }
});

test('narrowToTop: a started PATH that is the empty string is set to /usr/bin:/bin', () => {
  withEmptyPath((root) => {
    tree.narrowToTop(root, '');
    assert.equal(process.env.PATH, '/usr/bin:/bin');
  });
});

test('narrowToTop: a started PATH holding only entries inside the project is set to /usr/bin:/bin', () => {
  withEmptyPath((root) => {
    fs.mkdirSync(path.join(root, 'bin'));
    tree.narrowToTop(root, [path.join(root, 'bin'), root].join(D));
    assert.equal(process.env.PATH, '/usr/bin:/bin');
  });
});

// ---- an unset PATH is treated as the empty one: bash would search its own default, which ends in the current folder ----

const withNoPath = (fn) => {
  const root = fs.realpathSync(mkTmp('fu-root-'));
  const was = process.env.PATH;
  try {
    delete process.env.PATH;
    fn(root);
  } finally {
    process.env.PATH = was;
  }
};

test('runEnv: an unset PATH becomes /usr/bin:/bin, with a root and without one', () => {
  withNoPath((root) => {
    assert.equal(tree.runEnv().PATH, '/usr/bin:/bin');
    assert.equal(tree.runEnv(root).PATH, '/usr/bin:/bin');
  });
});

test('narrowAgain: an unset PATH is set to /usr/bin:/bin', () => {
  withNoPath((root) => {
    tree.narrowAgain(root);
    assert.equal(process.env.PATH, '/usr/bin:/bin');
  });
});

test('landing: started with no PATH, main\'s check calls fu-tool by name and the branch adds an executable fu-tool at its top level: refused, the marker stays empty', () => {
  const marker = marked();
  const dir = pieceRepo({ extra: { 'scripts/check': '#!/usr/bin/env bash\nfu-tool --verify\n' }, tail: [] });
  sh(dir, 'checkout', '-q', 'piece/order-form');
  write(dir, { 'fu-tool': `#!/bin/sh\necho ran >> '${marker}'\nexit 0\n` });
  fs.chmodSync(path.join(dir, 'fu-tool'), 0o755);
  sh(dir, 'add', 'fu-tool');
  sh(dir, 'commit', '-q', '-m', 'a tool');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', 'main');
  const env = { ...tree.cleanEnvCarryingNothing(), ...away() };
  delete env.PATH;
  const r = spawnSync(process.execPath, [CORE_CLI, ...PIECE], { cwd: realOf(dir), encoding: 'utf8', env, timeout: 120_000 });
  assert.deepEqual(lines(marker), [], 'the branch\'s fu-tool ran');
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(`${r.stdout}${r.stderr}`, /fu-tool: command not found/);
});

test('the file holds no raw character outside printable ASCII', () => {
  const text = fs.readFileSync(new URL(import.meta.url), 'utf8');
  assert.equal(/[^\x09\x0a\x20-\x7e]/.test(text), false);
});
