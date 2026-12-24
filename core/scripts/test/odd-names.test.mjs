// Hooks, filters and merge drivers with odd names: the empty name, one holding U+2028 or U+2029, one
// that is not UTF-8. Each is switched off by its name, or the landing is refused before it changes
// anything. Every row builds made-up repositories; a marker program logs each run.
// Run with `node --import ./core/scripts/test/isolated-home.mjs --test <file>`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { mkTmp, sh, write, commit, land, head, hook, porcelain, refuses, succeeds, makeRepo, pieceRepo, lockDir } from './land-kit.mjs';
import { rig } from './hook-land-kit.mjs';
import { scenario, install } from './install-land-kit.mjs';

const PIECE = ['piece', 'order-form'];
const PAGES = ['pages', 'Edit a page'];
const rule = () => import('../lib/config-names.mjs');

const ODD = [['the empty name', ''], ['a name holding U+2028', 'a\u2028b'], ['a name holding U+2029', 'a\u2029b']];
// controls: names that were switched off before
const PLAIN = [['a name with a dot', 'a.b'], ['a name with an equals sign', 'a=b'], ['a name holding U+0085', 'a\u0085b'], ['a name in mixed case', 'FaKe']];
const NOT_UTF8 = [['the byte ff', Buffer.from([0xff])], ['a cut-off sequence', Buffer.from([0xe2, 0x80])]];

function markers() {
  const dir = mkTmp('on-mark-');
  const log = path.join(dir, 'ran');
  const script = path.join(dir, 'mark');
  fs.writeFileSync(script, `#!/bin/sh\necho "$1" >> '${log}'\n[ "$2" = cat ] && cat\nexit 0\n`, { mode: 0o755 });
  return { dir, script, ran: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''), reset: () => fs.rmSync(log, { force: true }) };
}
const setTime = (file, ms) => fs.utimesSync(file, new Date(ms), new Date(ms));
function settle(dir, rel) {
  setTime(path.join(dir, rel), Date.UTC(2020, 0, 1));
  sh(dir, 'status', '--porcelain');
}
const bytes = (...parts) => Buffer.concat(parts.map((p) => Buffer.from(p)));
// git config cannot be given every such name, so the section is appended to the file as bytes
const addSection = (dir, kind, name, lines) => fs.appendFileSync(path.join(dir, '.git', 'config'), bytes(`[${kind} "`, name, `"]\n${lines.map((l) => `\t${l}\n`).join('')}`));
const addHook = (dir, name, m) => addSection(dir, 'hook', name, ['event = pre-commit', `command = ${m.script} config-hook`]);
const addFilter = (dir, name, m) => addSection(dir, 'filter', name, [`clean = ${m.script} clean cat`, `smudge = ${m.script} smudge cat`]);
// The row's program is one git really runs, so its silence in a landing means something.
function armed(dir, m, args) {
  const r = spawnSync('git', args, { cwd: dir, env: cleanEnvCarryingNothing() });
  assert.equal(r.status, 0, String(r.stderr));
  assert.notEqual(m.ran(), '', 'git runs the program as configured');
  m.reset();
}
const armedHook = (dir, m) => armed(dir, m, ['hook', 'run', 'pre-commit']);
const armedFilter = (dir, m) => armed(dir, m, ['cat-file', '--filters', 'HEAD:x.txt']);

function pagesRepo() {
  const dir = makeRepo();
  write(dir, { 'docs/product/lead.md': '# Lead\n' });
  return dir;
}
// x.txt, under the filter, is changed on the piece branch and on main
function filterRepo(name) {
  const attrs = bytes('x.txt filter=', name, '\n');
  const dir = pieceRepo({ extra: { '.gitattributes': attrs, 'x.txt': 'one\ntwo\nthree\n' }, files: { 'x.txt': 'ONE\ntwo\nthree\n' } });
  commit(dir, { 'x.txt': 'one\ntwo\nTHREE\n' }, 'main edit');
  settle(dir, 'x.txt');
  return dir;
}

// ---- landingEnv ----

for (const [label, name] of [...ODD, ...PLAIN]) {
  test(`a config hook with ${label} leaves no marker, and the pages landing lands`, () => {
    const m = markers();
    const dir = pagesRepo();
    addHook(dir, name, m);
    armedHook(dir, m);
    succeeds(dir, PAGES);
    assert.equal(m.ran(), '', 'the hook never ran');
  });

  test(`a filter with ${label} leaves no marker at the merge of a filtered path`, () => {
    const m = markers();
    const dir = filterRepo(name);
    addFilter(dir, name, m);
    armedFilter(dir, m);
    const r = land(dir, PIECE);
    assert.equal(m.ran(), '', 'no filter ran');
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  });
}

for (const [label, name] of NOT_UTF8) {
  test(`a hook whose name is not UTF-8 (${label}) refuses the landing before it changes anything`, () => {
    const m = markers();
    const dir = pagesRepo();
    addHook(dir, name, m);
    armedHook(dir, m);
    refuses(dir, PAGES, {}, /^land: refused: a hook in the repository's git configuration has a name that is not UTF-8$/);
    assert.equal(m.ran(), '', 'the hook never ran');
  });

  test(`a filter whose name is not UTF-8 (${label}) refuses the landing before it changes anything`, () => {
    const m = markers();
    const dir = filterRepo(name);
    addFilter(dir, name, m);
    armedFilter(dir, m);
    const h = head(dir);
    refuses(dir, PIECE, {}, /^land: refused: a filter in the repository's git configuration has a name that is not UTF-8$/);
    assert.equal(head(dir), h, 'main unmoved');
    assert.equal(m.ran(), '', 'no filter ran');
  });
}

test('a hook and a filter whose name really holds U+FFFD are not refused as not UTF-8', () => {
  const m = markers();
  const dir = filterRepo('a\uFFFDb');
  addFilter(dir, 'a\uFFFDb', m);
  addHook(dir, 'a\uFFFDb', m);
  succeeds(dir, PIECE);
  assert.equal(m.ran(), '');
});

// ---- the rule itself ----

test('splitKey: split at the first and the last dot, whatever the name holds', async () => {
  const { splitKey } = await rule();
  for (const name of [...ODD, ...PLAIN].map(([, n]) => n).concat('a.b.c', '.', 'a\nb')) {
    assert.deepEqual(splitKey(`Filter.${name}.Clean`), { section: 'filter', name, variable: 'clean' }, JSON.stringify(name));
  }
  for (const key of ['filter.clean', 'core', '']) assert.equal(splitKey(key), null, JSON.stringify(key));
});

const listing = (...keys) => bytes(...keys.flatMap((k) => [...[k].flat(), '\0']));

test('programKeys: the split keys of the listing; a key with one dot or none is left out', async () => {
  const { programKeys } = await rule();
  assert.deepEqual(programKeys(listing('user.name', 'core', 'filter..clean', 'hook.a\u2028b.command', 'merge.a.b.driver', 'hook.a\uFFFDb.command')), [
    { section: 'filter', name: '', variable: 'clean' },
    { section: 'hook', name: 'a\u2028b', variable: 'command' },
    { section: 'merge', name: 'a.b', variable: 'driver' },
    { section: 'hook', name: 'a\uFFFDb', variable: 'command' },
  ]);
  assert.deepEqual(programKeys(Buffer.alloc(0)), []);
});

test('programKeys: a program key whose name is not UTF-8 is refused; another key is not', async () => {
  const { programKeys } = await rule();
  const ff = Buffer.from([0xff]);
  for (const [section, variable, what] of [['hook', 'command', 'hook'], ['filter', 'clean', 'filter'], ['filter', 'smudge', 'filter'], ['filter', 'process', 'filter'], ['merge', 'driver', 'merge driver'], ['hook', 'event', 'hook']]) {
    assert.throws(() => programKeys(listing([`${section}.`, ff, `.${variable}`])), { message: `refused: a ${what} in the repository's git configuration has a name that is not UTF-8` }, `${section} ${variable}`);
  }
  assert.equal(programKeys(listing(['branch.', ff, '.remote'], ['filter.', ff, '.required'])).length, 2);
});

// ---- the undo ----

const UNDO_LINE = "land: refused: the landing could not be undone safely; main's checkout may differ from main";
// a name as printf in the check writes it
const octal = (name) => [...Buffer.from(name)].map((b) => `\\${b.toString(8).padStart(3, '0')}`).join('');
const appendInCheck = (name, lines) => `printf '[filter "${octal(name)}"]\\n${lines.map((l) => `\\t${l}\\n`).join('')}' >> .git/config`;
const undoRepo = (name, lines) => pieceRepo({
  repo: { check: `${appendInCheck(name, lines)}\nprintf other > big.bin\nexit 1` },
  extra: { '.gitattributes': bytes('big.bin filter=', name, '\n'), 'big.bin': 'big' },
});
const content = (dir) => fs.readFileSync(path.join(dir, 'big.bin'), 'utf8');

for (const [label, name] of ODD.slice(0, 2)) {
  test(`a failing check adds a filter with ${label}: the undo never runs it`, () => {
    const m = markers();
    const dir = undoRepo(name, [`clean = ${m.script} clean cat`, `smudge = ${m.script} smudge cat`]);
    const r = land(dir, PIECE);
    assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /^land: refused: /);
    assert.equal(m.ran(), '', 'the filter the check added never ran');
    assert.equal(content(dir), 'big', 'the file is back');
  });
}

test('a failing check changes the smudge of a filter with the empty name: the undo runs the start value, not the marker', () => {
  const start = markers();
  const m = markers();
  const dir = undoRepo('', [`smudge = ${m.script} smudge cat`]);
  settle(dir, 'big.bin');
  addSection(dir, 'filter', '', ['clean = cat', `smudge = ${start.script} smudge cat`]);
  const r = land(dir, PIECE);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.equal(m.ran(), '', "the check's marker never ran");
  assert.match(start.ran(), /smudge/, 'the undo ran the smudge as it was at the start');
  assert.equal(content(dir), 'big', 'the file is back');
});

test('a failing check adds a filter whose name is not UTF-8: it never runs, and one line says the undo could not be done', () => {
  const m = markers();
  const dir = undoRepo(Buffer.from([0xff]), [`clean = ${m.script} clean cat`, `smudge = ${m.script} smudge cat`]);
  const r = land(dir, PIECE);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.equal(m.ran(), '', 'the filter the check added never ran');
  assert.ok(r.stderr.split('\n').includes(UNDO_LINE), r.stderr);
  assert.equal(content(dir), 'other', 'the checkout write was skipped');
  assert.equal(fs.existsSync(lockDir(dir)), false, 'lock left behind');
});

test('a failing check adds a filter whose name is not UTF-8 and a config hook on refs: the hook does not run in the undo', () => {
  const m = markers();
  const hookLines = `printf '[hook "late"]\\n\\tevent = reference-transaction\\n\\tcommand = ${m.script} late\\n' >> .git/config`;
  // the check writes no ref after adding the hook, so every mark is from what came after it
  const dir = pieceRepo({ repo: { check: `${appendInCheck(Buffer.from([0xff]), ['smudge = false'])}\n${hookLines}\nexit 1` } });
  const r = land(dir, PIECE);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.ok(r.stderr.split('\n').includes(UNDO_LINE), r.stderr);
  assert.equal(m.ran(), '', 'the hook the check added never ran');
});

// ---- the guard on filter commands ----

for (const [label, name] of ODD.slice(0, 2)) {
  test(`a repository filter with ${label} that runs a file in the work tree is refused`, () => {
    const m = markers();
    const dir = pieceRepo({ extra: { 'tools/smudge.sh': `#!/bin/sh\n'${m.script}' tree\ncat\n` } });
    addSection(dir, 'filter', name, ['smudge = tools/smudge.sh']);
    refuses(dir, PIECE, {}, /^land: refused: the repository's filter \* runs tools\/smudge\.sh, a file in the work tree$/);
    assert.equal(m.ran(), '');
  });
}

// ---- the user's own filter ----

test("filterDriversOfMain: git's own separators only, and filter= with nothing names the empty driver", async () => {
  const { filterDriversOfMain } = await import('../lib/landing.mjs');
  const dir = makeRepo({ extra: { '.gitattributes': 'a filter=\nb\tfilter=a\u2028b\tx\r\n  c filter=a\u00a0b\n' } });
  assert.deepEqual([...filterDriversOfMain(dir)], ['', 'a\u2028b', 'a\u00a0b']);
});

for (const [label, name] of ODD.slice(0, 2)) {
  test(`the user's own filter with ${label}: a checkout made through it reads as clean and lands`, () => {
    const bin = mkTmp('on-lfs-');
    const script = path.join(bin, 'lfs');
    fs.writeFileSync(script, `#!/bin/sh\ncase "$1" in\nclean) printf 'pointer\\n'; cat ;;\nsmudge) sed 1d ;;\nesac\n`, { mode: 0o755 });
    const dir = pieceRepo({ extra: { '.gitattributes': `big.bin filter=${name}\n`, 'big.bin': 'pointer\nbig\n' } });
    fs.rmSync(path.join(dir, 'big.bin'));
    sh(dir, 'config', `filter.${name}.smudge`, `${script} smudge`);
    sh(dir, 'checkout', '--', 'big.bin');
    sh(dir, 'config', '--unset', `filter.${name}.smudge`);
    assert.equal(content(dir), 'big\n');
    sh(dir, 'status', '--porcelain');
    setTime(path.join(dir, 'big.bin'), Date.now() + 60_000);
    const home = mkTmp('on-home-');
    fs.writeFileSync(path.join(home, '.gitconfig'), `[filter "${name}"]\n\tclean = ${script} clean\n\tsmudge = ${script} smudge\n`);
    succeeds(dir, PIECE, { HOME: home, XDG_CONFIG_HOME: mkTmp('on-xdg-') });
  });
}

// ---- main goes back whatever the undo can do ----

const mainOf = (dir) => sh(dir, 'rev-parse', 'refs/heads/main').trim();
const notUtf8InAHook = `printf '[filter "\\377"]\\n\\tsmudge = false\\n' >> .git/config`;
const LANDINGS = {
  piece: () => ({ dir: pieceRepo(), args: PIECE, env: {} }),
  pages: () => ({ dir: pagesRepo(), args: PAGES, env: {} }),
  upgrade: () => rig('upgrade'),
};

for (const [form, make] of Object.entries(LANDINGS)) {
  test(`land ${form}: a pre-commit hook adds a filter whose name is not UTF-8, and main goes back all the same`, () => {
    const { dir, args, env } = make();
    hook(dir, 'pre-commit', notUtf8InAHook);
    const h = mainOf(dir);
    const r = land(dir, args, env);
    assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
    assert.ok(r.stderr.split('\n').includes(UNDO_LINE), r.stderr);
    assert.equal(mainOf(dir), h, 'main unmoved');
    assert.equal(sh(dir, 'symbolic-ref', 'HEAD').trim(), 'refs/heads/main');
    assert.equal(fs.existsSync(lockDir(dir)), false, 'lock left behind');
    if (form === 'pages') assert.equal(fs.readFileSync(path.join(dir, 'docs/product/lead.md'), 'utf8'), '# Lead\n', "the lead's edit is in the checkout");
  });
}

// ---- the status that asks whether main is clean ----

for (const [label, name] of [['a plain name', 'x'], ['the empty name', ''], ['a name holding U+2028', 'a\u2028b']]) {
  test(`a config hook on the index with ${label} leaves no marker at the clean status`, () => {
    const m = markers();
    const dir = pieceRepo();
    addSection(dir, 'hook', name, ['event = post-index-change', `command = ${m.script} index-hook`]);
    armed(dir, m, ['hook', 'run', 'post-index-change']);
    setTime(path.join(dir, 'src/a.txt'), Date.now() + 60_000);
    succeeds(dir, PIECE);
    assert.equal(m.ran(), '', 'the hook never ran');
  });
}

test("the repository's own filter still runs at the clean status: a checkout made through it lands", () => {
  const bin = mkTmp('on-own-');
  const script = path.join(bin, 'lfs');
  fs.writeFileSync(script, `#!/bin/sh\ncase "$1" in\nclean) printf 'pointer\\n'; cat ;;\nsmudge) sed 1d ;;\nesac\n`, { mode: 0o755 });
  const dir = pieceRepo({ extra: { '.gitattributes': 'big.bin filter=own\n', 'big.bin': 'pointer\nbig\n' } });
  fs.rmSync(path.join(dir, 'big.bin'));
  sh(dir, 'config', 'filter.own.smudge', `${script} smudge`);
  sh(dir, 'checkout', '--', 'big.bin');
  sh(dir, 'config', 'filter.own.clean', `${script} clean`);
  assert.equal(content(dir), 'big\n');
  sh(dir, 'status', '--porcelain');
  setTime(path.join(dir, 'big.bin'), Date.now() + 60_000);
  succeeds(dir, PIECE);
});

// ---- the git calls of a landing that do not run under its environment ----

// Commands that write no index, ref or checkout. symbolic-ref only with one name to read.
const READS = ['config', 'rev-parse', 'for-each-ref', 'symbolic-ref', 'ls-files', 'ls-tree', 'show', 'cat-file', 'interpret-trailers'];
// A git on PATH that notes each call without the landing's switches: its folder, its GIT_DIR, its words.
function standIn() {
  const bin = mkTmp('on-bin-');
  const log = path.join(bin, 'calls');
  const real = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nif ! /usr/bin/env | /usr/bin/grep -q '^GIT_CONFIG_KEY_[0-9]*=commit\\.gpgsign$'; then\n  line=; for a in "$@"; do line="$line $a"; done\n  printf '%s|%s|%s\\n' "$PWD" "$GIT_DIR" "$line" | /usr/bin/head -n 1 >> '${log}'\nfi\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const calls = (repo) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []).map((l) => {
    const [cwd, gitDir, ...rest] = l.split('|');
    const all = rest.join('|').trim().split(' ');
    // the command and its arguments, the options before it left out
    const words = [...all];
    while (words.length > 0 && words[0].startsWith('-')) words.splice(0, ['-c', '-C', '--attr-source'].includes(words[0]) ? 2 : 1);
    const inside = (p) => p === repo || p.startsWith(`${repo}${path.sep}`);
    const where = gitDir !== '' && !inside(gitDir) ? 'private git dir' : inside(cwd) || all.includes('-C') || all.includes('--git-dir') ? 'repository' : 'elsewhere';
    return { where, words };
  });
  return { bin, calls };
}
const writes = ({ where, words }) => {
  if (where !== 'repository') return false;
  if (words[0] === 'symbolic-ref') return words.slice(1).filter((a) => !a.startsWith('-')).length > 1;
  return !READS.includes(words[0]);
};
function noted(form, before = () => {}) {
  const s = standIn();
  let r;
  let dir;
  if (form === 'install') {
    const made = scenario({ files: { 'src/a.txt': 'a\n' } });
    dir = made.repo;
    made.env = { ...made.env, PATH: `${s.bin}:${made.env.PATH}` };
    r = install(made);
  } else {
    const made = rig(form);
    dir = made.dir;
    before(dir);
    r = land(dir, made.args, { ...made.env, PATH: `${s.bin}:${process.env.PATH}` });
  }
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  return s.calls(fs.realpathSync(dir));
}
for (const form of ['prd', 'design', 'piece', 'outside', 'pages', 'install', 'upgrade']) {
  test(`land ${form}: no git call outside the landing's environment writes the repository's index, a ref or the checkout`, (t) => {
    const calls = noted(form);
    assert.ok(calls.some((c) => c.where === 'repository'), 'the stand-in saw the landing');
    for (const where of ['repository', 'private git dir', 'elsewhere']) {
      t.diagnostic(`${form}, ${where}: ${[...new Set(calls.filter((c) => c.where === where).map((c) => c.words[0]))].sort().join(' ')}`);
    }
    assert.deepEqual(calls.filter(writes).map((c) => c.words.join(' ')), []);
  });
}

// Git LFS writes such a filter into the user's or the Mac's configuration. Its words are looked for among the
// names at the top of every branch, so the landing lists the branches.
test("land piece, with Git LFS's filter configured: the branches are listed, and no such git call writes", () => {
  const calls = noted('piece', (dir) => sh(dir, 'config', 'filter.lfs.clean', 'git-lfs clean -- %f'));
  assert.ok(calls.some((c) => c.where === 'repository' && c.words[0] === 'for-each-ref'), 'the branches were listed');
  assert.deepEqual(calls.filter(writes).map((c) => c.words.join(' ')), []);
});

// ---- a hook with an event and no command ----

const eventOnly = `printf '[hook "late"]\\n\\tevent = reference-transaction\\n' >> .git/config`;
function whole(dir, args) {
  const h = mainOf(dir);
  const r = land(dir, args);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.equal(mainOf(dir), h, 'main unmoved');
  assert.equal(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), false, 'merge left behind');
  assert.equal(fs.existsSync(lockDir(dir)), false, 'lock left behind');
  // the section stays, and git stops on it: it comes out before the status is read
  const config = path.join(dir, '.git', 'config');
  const text = fs.readFileSync(config, 'utf8');
  assert.ok(text.includes('[hook "late"]'), 'the section was added');
  fs.writeFileSync(config, text.replace('[hook "late"]\n\tevent = reference-transaction\n', ''));
}

test('a failing check adds a hook with an event and no command: the undo is whole', () => {
  const dir = pieceRepo({ repo: { check: `${eventOnly}\nexit 1` } });
  whole(dir, PIECE);
  assert.equal(porcelain(dir), '');
});

test('a pre-commit hook adds a hook with an event and no command: the undo of a piece is whole', () => {
  const dir = pieceRepo();
  hook(dir, 'pre-commit', eventOnly);
  whole(dir, PIECE);
  assert.equal(porcelain(dir), '');
});

test('a pre-commit hook adds a hook with an event and no command: the undo of land pages is whole', () => {
  const dir = pagesRepo();
  hook(dir, 'pre-commit', eventOnly);
  const before = porcelain(dir);
  whole(dir, PAGES);
  assert.equal(porcelain(dir), before);
});

// ---- the attributes reading ----

test('filterDriversOfMain: a carriage return ends a name, and a byte order mark is not part of the first line', async () => {
  const { filterDriversOfMain } = await import('../lib/landing.mjs');
  const dir = makeRepo({
    extra: {
      '.gitattributes': '\uFEFF* filter=first\nd filter=e\r\n',
      'sub/.gitattributes': '\uFEFF# filter=a-comment\n',
    },
  });
  assert.deepEqual([...filterDriversOfMain(dir)], ['first', 'e']);
});
