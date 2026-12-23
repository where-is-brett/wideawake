// What a move writes, worked out from main alone: the two version lines, the rule block and the
// hand-over scripts that differ.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HANDOVER, moveEdits, scriptEdits } from '../lib/move.mjs';
import { copyAndBlock } from '../lib/land-upgrade.mjs';
import { write } from './land-kit.mjs';
import { kitGit, newRepo, tmpHome, versionCopy } from './install-kit.mjs';

const OLD_HASH = `sha256:${'a'.repeat(64)}`;
const NEW_HASH = `sha256:${'b'.repeat(64)}`;
const yaml = (version, hash) => `wideawake: ${version}\ncore_hash: ${hash}\ncore_from: user\nproject: tea-stand\nprincipal:\n  name: Marlo\n`;
const PAGE = '# Tea stand\n\nthe old block\n';
const NEW_PAGE = '# Tea stand\n\nthe new block\n';
const NAMES = ['check', 'land', 'status'];
const scriptText = (name) => `#!/bin/sh\necho tea-stand ${name}\n`;
const NOT_RUNNABLE = (name) => `core.fileMode is false, so git would not record scripts/${name} as runnable; set it to true and run this again`;

// A version's files as readVersion returns them; `text` gives the bytes of each script.
const versionFiles = (text = scriptText) =>
  new Map(NAMES.map((n) => [`core/scripts/handover/${n}`, { mode: '100755', bytes: Buffer.from(text(n)) }]));
const otherFiles = () => versionFiles((n) => `${scriptText(n)}echo and more\n`);

// A project on main: the project file, the rule page unless `page` is null, and the three scripts
// but those in `missing`; those in `plain` are not runnable, those in `linked` are links, those in
// `folders` are folders. With `pageLink` the rule page is a link; with `scriptsFile`, `scripts` is a
// file.
function project({ page = PAGE, missing = [], plain = [], linked = [], folders = [], pageLink = false, scriptsFile = false, projectText = yaml('0.1.0', OLD_HASH) } = {}) {
  const root = newRepo('move-', 'main');
  write(root, { 'wideawake.yaml': projectText, ...(page === null || pageLink ? {} : { 'CLAUDE.md': page }) });
  if (pageLink) fs.symlinkSync('elsewhere', path.join(root, 'CLAUDE.md'));
  if (scriptsFile) write(root, { scripts: 'tea\n' });
  else fs.mkdirSync(path.join(root, 'scripts'));
  for (const n of NAMES) {
    if (scriptsFile || missing.includes(n)) continue;
    const file = path.join(root, 'scripts', n);
    if (linked.includes(n)) {
      fs.symlinkSync('elsewhere', file);
      continue;
    }
    if (folders.includes(n)) {
      write(root, { [`scripts/${n}/brew`]: 'brew\n' });
      continue;
    }
    fs.writeFileSync(file, scriptText(n));
    fs.chmodSync(file, plain.includes(n) ? 0o644 : 0o755);
  }
  kitGit(root, 'add', '-A');
  kitGit(root, 'commit', '-q', '-m', 'tea stand');
  return { root, mainTree: kitGit(root, 'rev-parse', 'main^{tree}').trim() };
}

// The block maker: the page it is given becomes `value`, and each call is kept.
function blockStub(value = NEW_PAGE, problem = null) {
  const calls = [];
  const block = (page, projectText) => {
    calls.push([page, projectText]);
    return { value: problem === null ? value : null, problem };
  };
  return { block, calls };
}

const move = (p, { version = '0.2.0', hash = NEW_HASH, files = versionFiles(), block = blockStub().block } = {}) =>
  moveEdits({ root: p.root, mainTree: p.mainTree, version, hash, files, block });
const keys = (edits) => [...edits.keys()].sort();
const blobText = (root, oid) => kitGit(root, 'cat-file', 'blob', oid);
// A move that cannot be made names its problem and writes nothing.
function assertProblem(got, problem) {
  assert.equal(got.problem, problem);
  assert.equal(got.edits.size, 0);
  assert.deepEqual(got.protectedPaths, []);
}

test('the three hand-over scripts have one list', () => {
  assert.deepEqual(HANDOVER, ['land', 'check', 'status']);
});

test('a move to other scripts writes the version lines, the rule block and the three scripts', () => {
  const p = project();
  const { block, calls } = blockStub();
  const files = otherFiles();
  const got = move(p, { files, block });
  assert.equal(got.problem, null);
  assert.deepEqual(got.protectedPaths, ['CLAUDE.md', 'scripts/check', 'scripts/land', 'scripts/status', 'wideawake.yaml']);
  assert.deepEqual(keys(got.edits), got.protectedPaths);
  assert.equal(got.edits.get('wideawake.yaml'), yaml('0.2.0', NEW_HASH));
  assert.equal(got.edits.get('CLAUDE.md'), NEW_PAGE);
  // the block is made from main's page and the new project file
  assert.deepEqual(calls, [[PAGE, yaml('0.2.0', NEW_HASH)]]);
  for (const n of NAMES) {
    const edit = got.edits.get(`scripts/${n}`);
    assert.deepEqual(Object.keys(edit).sort(), ['mode', 'oid', 'replace']);
    assert.equal(edit.mode, '100755');
    assert.equal(edit.replace, true);
    assert.equal(blobText(p.root, edit.oid), files.get(`core/scripts/handover/${n}`).bytes.toString('utf8'));
  }
  // it reads main and writes nothing to the checkout
  assert.equal(kitGit(p.root, 'status', '--porcelain', '-uall'), '');
});

test('equal scripts are not written', () => {
  const got = move(project());
  assert.equal(got.problem, null);
  assert.deepEqual(got.protectedPaths, ['CLAUDE.md', 'wideawake.yaml']);
  assert.deepEqual(keys(got.edits), got.protectedPaths);
});

test('a script that is not runnable on main is written, though its bytes are the same', () => {
  const got = move(project({ plain: ['check'] }));
  assert.equal(got.problem, null);
  assert.deepEqual(got.protectedPaths, ['CLAUDE.md', 'scripts/check', 'wideawake.yaml']);
  assert.equal(got.edits.get('scripts/check').mode, '100755');
});

test('a missing script is written', () => {
  const p = project({ missing: ['status'] });
  const got = move(p);
  assert.equal(got.problem, null);
  assert.deepEqual(got.protectedPaths, ['CLAUDE.md', 'scripts/status', 'wideawake.yaml']);
  const edit = got.edits.get('scripts/status');
  assert.equal(edit.mode, '100755');
  assert.equal(blobText(p.root, edit.oid), scriptText('status'));
});

test('the script edits alone are those of the scripts that differ', () => {
  const p = project({ missing: ['land'] });
  assert.deepEqual(keys(scriptEdits(p.root, p.mainTree, versionFiles())), ['scripts/land']);
});

test('with no rule page there is no page edit, and no block is made', () => {
  const p = project({ page: null });
  const { block, calls } = blockStub();
  const got = move(p, { files: otherFiles(), block });
  assert.equal(got.problem, null);
  assert.deepEqual(got.protectedPaths, ['scripts/check', 'scripts/land', 'scripts/status', 'wideawake.yaml']);
  assert.deepEqual(keys(got.edits), got.protectedPaths);
  assert.deepEqual(calls, []);
});

test('the same version and hash with nothing missing writes nothing', () => {
  const got = move(project(), { version: '0.1.0', hash: OLD_HASH, block: blockStub(PAGE).block });
  assert.equal(got.problem, null);
  assert.equal(got.edits.size, 0);
  assert.deepEqual(got.protectedPaths, []);
});

test('with core.fileMode false, a missing script is a problem', () => {
  const p = project({ missing: ['land'] });
  kitGit(p.root, 'config', 'core.fileMode', 'false');
  assertProblem(move(p), NOT_RUNNABLE('land'));
});

test('with core.fileMode false and two scripts missing, the problem names the first handed over', () => {
  const p = project({ missing: ['check', 'land'] });
  kitGit(p.root, 'config', 'core.fileMode', 'false');
  assertProblem(move(p), NOT_RUNNABLE('land'));
});

test('with core.fileMode false, a script that is not runnable on main is a problem', () => {
  const p = project({ plain: ['status'] });
  kitGit(p.root, 'config', 'core.fileMode', 'false');
  assertProblem(move(p), NOT_RUNNABLE('status'));
});

test('with core.fileMode false, runnable scripts with other bytes are no problem', () => {
  const p = project();
  kitGit(p.root, 'config', 'core.fileMode', 'false');
  const got = move(p, { files: otherFiles() });
  assert.equal(got.problem, null);
  assert.equal(got.edits.size, 5);
});

test('a problem from the version lines comes back unchanged, with no edits', () => {
  const p = project({ projectText: `${yaml('0.1.0', OLD_HASH).replace('wideawake: 0.1.0', 'wideawake: "0.1.0"')}` });
  const { block, calls } = blockStub();
  const got = move(p, { files: otherFiles(), block });
  assertProblem(got, 'wideawake.yaml: the wideawake line is not "wideawake: <value>" with an optional comment');
  assert.deepEqual(calls, []);
});

test('a problem from the block comes back unchanged, with no edits', () => {
  const got = move(project(), { files: otherFiles(), block: blockStub(null, 'the tea stand has no block').block });
  assertProblem(got, 'the tea stand has no block');
});

test('a rule page on main that is not UTF-8 is a problem, and no block is made', () => {
  const p = project({ page: Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]) });
  const { block, calls } = blockStub();
  const got = move(p, { files: otherFiles(), block });
  assertProblem(got, 'CLAUDE.md is not UTF-8; Wideawake places its block only in a UTF-8 page');
  assert.deepEqual(calls, []);
});

test('a version that lacks a hand-over script is a problem, and no block is made', () => {
  const files = otherFiles();
  files.delete('core/scripts/handover/check');
  const { block, calls } = blockStub();
  const got = move(project(), { files, block });
  assertProblem(got, 'the installed Wideawake 0.2.0 hands over no scripts/check');
  assert.deepEqual(calls, []);
});

// A main the lander would refuse gives no edits, so nothing is asked that cannot land.
function refusedBeforeTheBlock(options, problem) {
  const { block, calls } = blockStub();
  const got = move(project(options), { files: otherFiles(), block });
  assertProblem(got, problem);
  assert.deepEqual(calls, []);
}
const NOT_PLAIN = 'scripts/land on main is not a plain file, and the move writes one there; take it away first';

test('a link on main at the path of a script is a problem, and no block is made', () => {
  refusedBeforeTheBlock({ linked: ['land'] }, NOT_PLAIN);
});

test('a folder on main at the path of a script is a problem, and no block is made', () => {
  refusedBeforeTheBlock({ folders: ['land'] }, NOT_PLAIN);
});

test('a `scripts` on main that is not a folder is a problem, and no block is made', () => {
  refusedBeforeTheBlock({ scriptsFile: true }, 'scripts on main is not a folder, and the move writes files in it; make it a folder first');
});

test('a rule page on main that is not a plain file is a problem, and no block is made', () => {
  refusedBeforeTheBlock({ pageLink: true }, 'CLAUDE.md is not a regular file on main');
});

const ownCheck = (check) => `wideawake.yaml says "check: ${check}", and the move writes that file, so it would replace the project's own check; move the check to another file and name that file there first`;
const checking = (check) => `${yaml('0.1.0', OLD_HASH)}check: ${check}\n`;

test("a project whose own check is at a script's path is refused", () => {
  // the scripts on main hold the version's own bytes, so nothing but the check line stands in the way
  const at = (line, given = line, options = {}) => {
    const { block, calls } = blockStub();
    const got = move(project({ projectText: checking(line), ...options }), { block });
    assertProblem(got, ownCheck(given));
    assert.deepEqual(calls, []);
  };
  for (const n of NAMES) at(`scripts/${n}`);
  at('./scripts/check', 'scripts/check');
  at('Scripts/Check');
  // before every other problem
  at('scripts/land', 'scripts/land', { linked: ['land'] });
  at('scripts/check', 'scripts/check', { scriptsFile: true });
  const got = move(project({ projectText: checking('scripts/project-check') }), { files: otherFiles() });
  assert.equal(got.problem, null);
  assert.equal(got.edits.size, 5);
});

const IGNORED = (name, by) => `scripts/${name} is ignored by git, so the move cannot add it; take the line that ignores it out of ${by} first`;
const ignoring = (p, file, text) => write(p.root, { [file]: text });

test('a missing script that git ignores is a problem, and no block is made', () => {
  for (const [file, text] of [['.gitignore', 'scripts/land\n'], ['scripts/.gitignore', 'land\n'], ['.git/info/exclude', 'scripts/land\n']]) {
    const p = project({ missing: ['land'] });
    ignoring(p, file, text);
    const { block, calls } = blockStub();
    assertProblem(move(p, { block }), IGNORED('land', file));
    assert.deepEqual(calls, []);
  }
});

test('a missing script ignored by a file outside the project is named with that file', () => {
  const p = project({ missing: ['check'] });
  const file = path.join(path.dirname(p.root), `${path.basename(p.root)}-ignores`);
  fs.writeFileSync(file, 'check\n');
  kitGit(p.root, 'config', 'core.excludesFile', file);
  assertProblem(move(p), IGNORED('check', file));
});

test('an ignore line is no problem when a later one takes the script back, or when main has it', () => {
  const back = project({ missing: ['land'] });
  ignoring(back, '.gitignore', 'scripts/*\n!scripts/land\n');
  assert.equal(move(back).problem, null);
  const held = project();
  ignoring(held, '.gitignore', 'scripts/\n');
  const got = move(held, { files: otherFiles() });
  assert.equal(got.problem, null);
  assert.equal(got.edits.size, 5);
});

test('the private copy of a version gives its block and its hashed files', () => {
  const home = tmpHome();
  const { dir, hash } = versionCopy(home, '0.2.0');
  const asked = { dir, v: '0.2.0', from: '/tea-stand', want: hash, home, page: '# Tea stand\n', yaml: yaml('0.2.0', hash) };
  const got = copyAndBlock(asked);
  assert.equal(got.block.problem, null);
  assert.match(got.block.value, /^# Tea stand\n/);
  assert.notEqual(got.block.value, asked.page);
  for (const n of NAMES) {
    assert.deepEqual(got.files.get(`core/scripts/handover/${n}`).bytes, fs.readFileSync(path.join(dir, 'core', 'scripts', 'handover', n)));
  }
  assert.equal(copyAndBlock({ ...asked, page: null }).block, null);
  assert.throws(() => copyAndBlock({ ...asked, want: OLD_HASH }), (e) =>
    e.message.includes(`the installed Wideawake 0.2.0 hashes to ${hash}, and its change log entry on /tea-stand's main says ${OLD_HASH}`));
});
