// The project's check, its folder and the seals: main's copy runs first, a detached writer that
// rewrites main's copy or the checkout's tracked helpers is refused, an untracked write beside the check
// still lands, and a helper beside the check is protected. Each case runs end to end in a throwaway
// repository. A detached writer is started by the check through `sh -c '( ( ... ) & ) &'`, so it
// outlives the check's own process. Each writer touches a done-marker as its last step and the check
// waits for that marker, so no row depends on a fixed sleep.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  mkTmp, sh, write, refuses, succeeds, turn, KIT_FORMAT,
  row, DOC, AGREED, RULINGS, makeRepo, pieceRepo, branch, PRINCIPAL_ANSWER,
} from './land-kit.mjs';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { openCopyFile, writeBlobFile, writeMainCopy } from '../lib/landing.mjs';

const namingTurn = (...paths) => turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: paths });
const WORDS = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
const LAND_WORDS = `Land order form\n\n${WORDS}`;

// A main with the agreed row and its design doc, `mainSetup` on main, then the piece branch with
// `branchSetup` and its Rulings commit, and back on main.
function checkRepo(mainSetup, branchSetup, mainTurn) {
  const dir = makeRepo({ rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })], extra: { [DOC]: '# Design\n' }, turns: [mainTurn] });
  mainSetup(dir);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'main check set up');
  sh(dir, 'checkout', '-q', '-b', 'piece/order-form');
  branchSetup(dir);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'work');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', RULINGS.msgs[0], '-m', RULINGS.msgs[1]);
  sh(dir, 'checkout', '-q', 'main');
  return dir;
}
const exec = (d, rel, text) => {
  write(d, { [rel]: text });
  fs.chmodSync(path.join(d, rel), 0o755);
};

// The text of a shell line that starts `body` as a writer outside the check's process group of work:
// double forked, output closed. Its positional arguments are the words after the line.
const detached = (body, ...args) => `sh -c '( ( ${body} ) >/dev/null 2>&1 & ) &' sh ${args.join(' ')}`;
// Marker files in a folder of the test's own. `touch` is a writer's last step; `waitFor` polls for it
// (at most 30 s, then exit 3).
const marks = () => {
  const d = mkTmp('marks-');
  return (n) => path.join(d, n);
};
const touch = (f) => `: > "${f}"`;
const waitFor = (f) => `i=0; while [ ! -f "${f}" ]; do sleep 0.05; i=$((i+1)); [ $i -gt 600 ] && exit 3; done; true`;

// The check's own folder is the folder of its path, whichever copy of it runs.
const HELPER = 'echo ok\n';
const MAIN_CHECK = (...lines) => `#!/bin/sh\nd=$(dirname "$0")\n${lines.join('\n')}\nexit 0\n`;

// The branch changes the check's folder in a way that changes nothing else: a new file beside it.
const folderChange = (d) => {
  exec(d, 'scripts/check', '#!/bin/sh\nexit 0\n');
  write(d, { 'scripts/new.mjs': 'x\n' });
};
const FOLDER_TURN = namingTurn('scripts/check', 'scripts/new.mjs');
const withMain = (check, helper = HELPER, more = {}) => (d) => {
  write(d, { 'scripts/helper.sh': helper, ...more });
  exec(d, 'scripts/check', check);
};
const APPEND = 'printf "# x\\\\n" >>';
const REFUSE_MAIN = (p) => new RegExp(`^land: refused: main's own copy of the check changed while it ran: ${p}$`);

test("main's own copy of the check runs before the branch's check", () => {
  const log = path.join(mkTmp('order-'), 'log');
  const dir = checkRepo(
    withMain(MAIN_CHECK(`echo main >> '${log}'`)),
    (d) => {
      exec(d, 'scripts/check', `#!/bin/sh\necho branch >> '${log}'\nexit 0\n`);
      write(d, { 'scripts/new.mjs': 'x\n' });
    },
    FOLDER_TURN,
  );
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['main', 'branch']);
});

test("a detached writer that rewrites main's copy before main's check reads it is refused", () => {
  const m = marks();
  const dir = checkRepo(
    withMain(MAIN_CHECK(detached(`chmod u+w "$1"; ${APPEND} "$1"; ${touch(m('w'))}`, '"$d/helper.sh"'), waitFor(m('w')), '. "$d/helper.sh" > /dev/null')),
    folderChange,
    FOLDER_TURN,
  );
  const before = sh(dir, 'rev-parse', 'main').trim();
  refuses(dir, ['piece', 'order-form', '-m', LAND_WORDS], {}, REFUSE_MAIN('scripts/helper\\.sh'));
  assert.equal(sh(dir, 'rev-parse', 'main').trim(), before);
});

test("a detached writer that rewrites main's copy and puts it back is refused", () => {
  const m = marks();
  const dir = checkRepo(
    withMain(MAIN_CHECK(detached(`chmod u+w "$1"; ${APPEND} "$1"; printf "echo ok\\\\n" > "$1"; ${touch(m('w'))}`, '"$d/helper.sh"'), waitFor(m('w')))),
    folderChange,
    FOLDER_TURN,
  );
  refuses(dir, ['piece', 'order-form', '-m', LAND_WORDS], {}, REFUSE_MAIN('scripts/helper\\.sh'));
});

// renaming the check's folder changes the ctime of the folder that holds it, which sorts first
test("a detached writer that renames main's copy's check folder and puts it back is refused", () => {
  const m = marks();
  const dir = checkRepo(
    withMain(MAIN_CHECK(detached(`chmod u+w "$(dirname "$1")"; chmod u+w "$1"; mv "$1" "$1.moved"; mv "$1.moved" "$1"; ${touch(m('w'))}`, '"$d"'), waitFor(m('w')))),
    folderChange,
    FOLDER_TURN,
  );
  refuses(dir, ['piece', 'order-form', '-m', LAND_WORDS], {}, REFUSE_MAIN('\\.'));
});

test("a detached writer that swaps the folder holding main's copy and swaps it back is refused naming the extract folder", () => {
  // the writer puts a passing helper in a look-alike folder, main's check sources it, the writer puts
  // the real folder back; main's real helper says exit 1 and the look-alike says true (a helper that exits would end the check
  // before the put-back), so only the swap can make the check pass
  const m = marks();
  const dir = checkRepo(
    withMain(
      MAIN_CHECK(
        detached(
          `mv "$1" "$1.o"; mkdir -p "$1/scripts"; printf "true\\\\n" > "$1/scripts/helper.sh"; ${touch(m('swapped'))}; ${waitFor(m('sourced'))}; rm -rf "$1"; mv "$1.o" "$1"; ${touch(m('back'))}`,
          '"$(dirname "$d")"',
        ),
        waitFor(m('swapped')),
        '. "$d/helper.sh"',
        touch(m('sourced')),
        waitFor(m('back')),
      ),
      'exit 1\n',
    ),
    folderChange,
    FOLDER_TURN,
  );
  refuses(dir, ['piece', 'order-form', '-m', LAND_WORDS], {}, REFUSE_MAIN('\\.'));
});

test("the branch's code that main's check runs cannot make main's own copy pass, even through a detached writer", () => {
  // main's verdict says exit 1; the branch's src/tests.sh, run by main's check, rewrites it to exit 0
  const m = marks();
  const tests = `#!/bin/sh\n${detached(`chmod u+w "$1/verdict.sh"; printf "exit 0\\\\n" > "$1/verdict.sh";${touch(m('w'))}`, '"$1"')}\n`;
  const dir = checkRepo(
    withMain(MAIN_CHECK('sh src/tests.sh "$d"', waitFor(m('w')), '. "$d/verdict.sh"'), HELPER, { 'scripts/verdict.sh': 'exit 1\n', 'src/tests.sh': 'exit 0\n' }),
    (d) => {
      folderChange(d);
      write(d, { 'src/tests.sh': tests });
    },
    FOLDER_TURN,
  );
  const before = sh(dir, 'rev-parse', 'main').trim();
  refuses(dir, ['piece', 'order-form', '-m', LAND_WORDS], {}, REFUSE_MAIN('scripts/verdict\\.sh'));
  assert.equal(sh(dir, 'rev-parse', 'main').trim(), before);
});

test("a helper main's attributes mark export-ignore is still in main's copy, and main's check runs with it", () => {
  // main's copy is written from main's tree, not from an archive, so the attribute keeps nothing out
  const m = marks();
  const dir = checkRepo(
    withMain(MAIN_CHECK('. "$d/helper.sh"'), `: > "${m('used')}"\n`, { '.gitattributes': 'scripts/helper.sh export-ignore\n' }),
    folderChange,
    FOLDER_TURN,
  );
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
  assert.ok(fs.existsSync(m('used')), "main's check used the helper");
});

test('a detached writer that rewrites a tracked helper in the checkout and puts it back is refused', () => {
  // each case gets its own marker, so the second never finds the first one's and exits early
  const bodyOf = (m) => `${detached(`${APPEND} "$1"; printf "echo ok\\\\n" > "$1"; ${touch(m('w'))}`, 'scripts/helper.sh')}\n${waitFor(m('w'))}`;

  // the branch leaves the check's folder alone
  const alone = pieceRepo({ extra: { 'scripts/helper.sh': HELPER }, repo: { check: bodyOf(marks()) } });
  refuses(alone, ['piece', 'order-form'], {}, /^land: refused: the check's folder changed while the check ran: scripts\/helper\.sh$/);

  // the branch changes the folder: main's copy runs first, then the branch's check does the same
  const changed = checkRepo(
    (d) => write(d, { 'scripts/helper.sh': HELPER }),
    (d) => {
      exec(d, 'scripts/check', `#!/bin/sh\n${bodyOf(marks())}\nexit 0\n`);
      write(d, { 'scripts/new.mjs': 'x\n' });
    },
    FOLDER_TURN,
  );
  refuses(changed, ['piece', 'order-form', '-m', LAND_WORDS], {}, /^land: refused: the check's folder changed while the check ran: scripts\/helper\.sh$/);
});

test('a check that writes an untracked file in its own folder lands', () => {
  const dir = pieceRepo({ repo: { check: 'printf "x\\n" > scripts/scratch.txt' } });
  succeeds(dir, ['piece', 'order-form']);
});

// A project whose check is the file `check` at the top level, and a tracked helper in tools/.
function topRepo(checkText) {
  const dir = makeRepo({
    rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })],
    extra: { [DOC]: '# Design\n', check: checkText, 'tools/helper.sh': HELPER },
    yaml: { check: 'check' },
  });
  fs.chmodSync(path.join(dir, 'check'), 0o755);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '--amend', '--no-edit');
  branch(dir, 'piece/order-form', [{ files: { 'src/b.txt': 'b\n' }, msg: 'work' }, RULINGS]);
  return dir;
}

test('a check at the top level records only the check file', () => {
  // an untracked write elsewhere lands
  succeeds(topRepo('#!/bin/sh\nprintf "x\\n" > scratch.txt\nexit 0\n'), ['piece', 'order-form']);

  // a tracked helper elsewhere rewritten and put back lands: it is not recorded
  const m = marks();
  const helper = `#!/bin/sh\n${detached(`${APPEND} "$1"; printf "echo ok\\\\n" > "$1"; ${touch(m('w'))}`, 'tools/helper.sh')}\n${waitFor(m('w'))}\nexit 0\n`;
  succeeds(topRepo(helper), ['piece', 'order-form']);

  // the check file itself rewritten and put back is refused, naming it. The braces make the shell read
  // the whole script before it runs: read line by line, an emptied script ends the check too early
  const n = marks();
  const own = `#!/bin/sh\n{\n${detached(`${APPEND} "$1"; cat "$2" > "$1"; ${touch(n('w'))}`, 'check', `"${n('orig')}"`)}\n${waitFor(n('w'))}\nexit 0\n}\n`;
  fs.writeFileSync(n('orig'), own);
  refuses(topRepo(own), ['piece', 'order-form'], {}, /^land: refused: the check's folder changed while the check ran: check$/);
});

test('a helper beside the check needs a turn naming it', () => {
  const repo = (turns) => pieceRepo({
    turns,
    repo: { yaml: { protectedList: ['CLAUDE.md'] } },
    extra: { 'scripts/helper.sh': HELPER },
    files: { 'scripts/helper.sh': 'echo changed\n' },
  });
  const bare = repo(undefined);
  const before = sh(bare, 'rev-parse', 'main').trim();
  const r = refuses(bare, ['piece', 'order-form'], {}, /is protected/);
  assert.match(r.stderr, /Principal-words/);
  assert.equal(sh(bare, 'rev-parse', 'main').trim(), before);

  const named = repo([namingTurn('scripts/helper.sh')]);
  succeeds(named, ['piece', 'order-form', '-m', LAND_WORDS]);
});

// ---- main's copy is written by the landing itself, read-only from the first moment ----

// Trees made with plumbing only, so names a checkout would not hold (a .git component, two names that
// differ in case, a link, a gitlink) can be listed. `files` maps a path to { mode, content } or, for a
// gitlink, { mode: '160000' }. Returns { root, tree }.
const gitText = (cwd, input, ...args) => execFileSync('git', args, { cwd, input, encoding: 'utf8', env: cleanEnvCarryingNothing() }).trim();
function plumbTree(files) {
  const root = mkTmp('plumb-');
  gitText(root, undefined, 'init', '-q', `--object-format=${KIT_FORMAT}`);
  const nested = {};
  for (const [p, e] of Object.entries(files)) {
    const parts = p.split('/');
    let at = nested;
    for (const part of parts.slice(0, -1)) at = at[part] ??= {};
    at[parts.at(-1)] = e;
  }
  const build = (node) => {
    const lines = Object.entries(node).map(([name, e]) => {
      if (e.mode === undefined) return `040000 tree ${build(e)}\t${name}`;
      if (e.mode === '160000') return `160000 commit ${'1'.repeat(KIT_FORMAT === 'sha256' ? 64 : 40)}\t${name}`;
      return `${e.mode} blob ${gitText(root, e.content, 'hash-object', '-w', '--stdin')}\t${name}`;
    });
    return gitText(root, `${lines.join('\n')}\n`, 'mktree', '--missing');
  };
  return { root, tree: build(nested) };
}
// A copy folder is read-only after writing; a test turns it back before the tmp clean-up.
function unlock(p) {
  try {
    fs.chmodSync(p, 0o700);
    for (const n of fs.readdirSync(p)) if (fs.lstatSync(path.join(p, n)).isDirectory()) unlock(path.join(p, n));
  } catch {}
}
const intoFolder = () => {
  const d = mkTmp('into-');
  fs.chmodSync(d, 0o700);
  return d;
};
const CHECK_FILE = { mode: '100755', content: '#!/bin/sh\nexit 0\n' };
const modeOf = (p) => fs.lstatSync(p).mode & 0o777;
const writeCopy = (files) => {
  const { root, tree } = plumbTree(files);
  const into = intoFolder();
  try {
    writeMainCopy(root, tree, 'scripts/check', 'scripts', into);
  } catch (e) {
    unlock(into);
    throw e;
  }
  return into;
};

test("main's check runs on a copy with no write bit on any file and every folder at 0500", () => {
  const m = marks();
  const own = mkTmp('own-tmp-');
  const dir = checkRepo(
    withMain(MAIN_CHECK(
      `find "$d" -type f \\( -perm -u+w -o -perm -g+w -o -perm -o+w \\) > "${m('writable')}"`,
      `find "$d" "$(dirname "$d")" -type d ! -perm 500 > "${m('looseDirs')}"`,
      `find "$d" -type f | wc -l > "${m('count')}"`,
    )),
    folderChange,
    FOLDER_TURN,
  );
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS], { TMPDIR: own });
  assert.equal(fs.readFileSync(m('writable'), 'utf8'), '', 'a file of the copy had a write bit');
  assert.equal(fs.readFileSync(m('looseDirs'), 'utf8'), '', 'a folder of the copy was not 0500');
  assert.ok(Number(fs.readFileSync(m('count'), 'utf8').trim()) >= 2, 'the check and its helper were both in the copy');
});

test('a file of the copy is opened new, at its final read-only mode, and a second open of the name fails', () => {
  const d = mkTmp('open-');
  for (const [name, executable, mode] of [['plain', false, 0o400], ['exec', true, 0o500]]) {
    const f = path.join(d, name);
    const fd = openCopyFile(f, executable);
    try {
      assert.equal(fs.fstatSync(fd).mode & 0o777, mode, `${name}: the mode at creation`);
      assert.equal(fs.writeSync(fd, 'bytes'), 5, `${name}: the creating descriptor writes`);
    } finally {
      fs.closeSync(fd);
    }
    assert.equal(fs.readFileSync(f, 'utf8'), 'bytes');
    assert.throws(() => fs.closeSync(fs.openSync(f, fs.constants.O_WRONLY)), { code: 'EACCES' }, `${name}: no later open for writing`);
    assert.throws(() => openCopyFile(f, executable), { code: 'EEXIST' }, `${name}: O_EXCL`);
  }
});

test("a detached mmap writer cannot open main's copy of a helper for writing, and the landing goes on", () => {
  const m = marks();
  const writer = [
    'import mmap, os, sys, time',
    'target, log, end = sys.argv[1:4]',
    'def note(s):',
    "    with open(log, 'a') as f:",
    "        f.write(s + '\\n')",
    'try:',
    '    fd = os.open(target, os.O_RDWR)',
    'except PermissionError:',
    "    note('denied')",
    "    open(end, 'w').close()",
    '    sys.exit(0)',
    'size = os.fstat(fd).st_size',
    'm = mmap.mmap(fd, size)',
    'orig = bytes(m[:])',
    "m[:] = b'#' * size",
    'm.flush()',
    "note('written')",
    'm[:] = orig',
    'm.flush()',
    "note('back')",
    "open(end, 'w').close()",
    'time.sleep(5)',
    '',
  ].join('\n');
  const dir = checkRepo(
    withMain(
      MAIN_CHECK(detached('python3 -I "$1" "$2" "$3" "$4"', '"$d/writer.py"', '"$d/helper.sh"', `"${m('log')}"`, `"${m('end')}"`), waitFor(m('end'))),
      HELPER,
      { 'scripts/writer.py': writer },
    ),
    folderChange,
    FOLDER_TURN,
  );
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
  assert.equal(fs.readFileSync(m('log'), 'utf8'), 'denied\n', "the writer's open of the helper failed");
});

test("a detached plain writer cannot rewrite main's copy of a helper, records denied, and the landing goes through", () => {
  const m = marks();
  const dir = checkRepo(
    withMain(MAIN_CHECK(
      detached(`printf "# x\\\\n" >> "$1" 2>/dev/null || echo denied >> "$2"; ${touch(m('w'))}`, '"$d/helper.sh"', `"${m('log')}"`),
      waitFor(m('w')),
      `cat "$d/helper.sh" > "${m('after')}"`,
    )),
    folderChange,
    FOLDER_TURN,
  );
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
  assert.equal(fs.readFileSync(m('log'), 'utf8'), 'denied\n', 'the plain write failed');
  assert.equal(fs.readFileSync(m('after'), 'utf8'), HELPER, "the helper in main's copy is unchanged");
});

test("main's copy refuses a name with a .git component, in any letter case", () => {
  for (const name of ['.git', '.GIT', '.Git']) {
    const files = { 'scripts/check': CHECK_FILE, [`scripts/${name}/x`]: { mode: '100644', content: 'x\n' } };
    const { root, tree } = plumbTree(files);
    assert.match(gitText(root, undefined, 'ls-tree', '-r', '-t', '--name-only', tree), new RegExp(`scripts/\\${name}`), 'the tree lists the name');
    const into = intoFolder();
    try {
      assert.throws(
        () => writeMainCopy(root, tree, 'scripts/check', 'scripts', into),
        (e) => e.message.startsWith("refused: main's own copy of the check cannot be written: ") && new RegExp(`scripts/\\${name}(/x)?$`).test(e.message),
      );
    } finally {
      unlock(into);
    }
  }
});

test("main's copy refuses a listed path with a .. component or an absolute path", () => {
  // git cannot store such names, so the listing is handed in through the seam (`lsTree`, the text of ls-tree -r -t -z)
  const { root, tree } = plumbTree({ 'scripts/check': CHECK_FILE });
  const id = gitText(root, undefined, 'rev-parse', `${tree}:scripts/check`);
  const rec = (mode, p) => `${mode} blob ${id}\t${p}\0`;
  for (const bad of ['scripts/../x', '../x', '/etc/x', 'scripts/..']) {
    const into = intoFolder();
    try {
      assert.throws(
        () => writeMainCopy(root, tree, 'scripts/check', 'scripts', into, { lsTree: rec('100755', 'scripts/check') + rec('100644', bad) }),
        (e) => e.message === `refused: main's own copy of the check cannot be written: ${bad}`,
        bad,
      );
    } finally {
      unlock(into);
    }
  }
});

test("main's copy refuses a name that already exists because two names differ only in case", (t) => {
  const probe = mkTmp('case-');
  fs.writeFileSync(path.join(probe, 'a'), '');
  if (!fs.existsSync(path.join(probe, 'A'))) {
    t.skip("this test folder's volume is case-sensitive, so two names cannot collide");
    return;
  }
  const files = {
    'scripts/check': CHECK_FILE,
    'scripts/Helper.sh': { mode: '100644', content: 'one\n' },
    'scripts/helper.sh': { mode: '100644', content: 'two\n' },
  };
  const { root, tree } = plumbTree(files);
  const into = intoFolder();
  try {
    assert.throws(
      () => writeMainCopy(root, tree, 'scripts/check', 'scripts', into),
      (e) => e.message === "refused: main's own copy of the check cannot be written: scripts/helper.sh",
    );
  } finally {
    unlock(into);
  }
});

test("main's copy keeps an execute bit, makes a gitlink an empty folder, and links as main's tree says", () => {
  const into = writeCopy({
    'scripts/check': CHECK_FILE,
    'scripts/helper.sh': { mode: '100644', content: 'echo ok\n' },
    'scripts/tool.sh': { mode: '100755', content: '#!/bin/sh\n' },
    'scripts/link': { mode: '120000', content: 'helper.sh' },
    'scripts/sub': { mode: '160000' },
  });
  try {
    const s = path.join(into, 'scripts');
    assert.equal(modeOf(path.join(s, 'check')), 0o500);
    assert.equal(modeOf(path.join(s, 'tool.sh')), 0o500, 'a 100755 helper keeps its execute bit');
    assert.equal(modeOf(path.join(s, 'helper.sh')), 0o400);
    assert.equal(fs.readlinkSync(path.join(s, 'link')), 'helper.sh');
    assert.ok(fs.statSync(path.join(s, 'sub')).isDirectory(), 'a gitlink is a folder');
    assert.deepEqual(fs.readdirSync(path.join(s, 'sub')), [], 'and an empty one');
    for (const f of [into, s, path.join(s, 'sub')]) assert.equal(modeOf(f), 0o500, `${f} is a read-only folder`);
  } finally {
    unlock(into);
  }
});

test('a blob whose written bytes differ from the blob is refused as changed while it ran, naming its path', () => {
  const { root, tree } = plumbTree({ 'scripts/f': { mode: '100644', content: 'some bytes of a helper\n' } });
  const id = gitText(root, undefined, 'rev-parse', `${tree}:scripts/f`);
  const d = mkTmp('blob-');

  // untouched, the bytes written are the blob's
  writeBlobFile(root, 'scripts/f', id, path.join(d, 'ok'), false);
  assert.equal(fs.readFileSync(path.join(d, 'ok'), 'utf8'), 'some bytes of a helper\n');
  assert.equal(modeOf(path.join(d, 'ok')), 0o400);

  // one byte corrupted between the read and the write
  const flip = (chunk) => {
    const c = Buffer.from(chunk);
    c[0] ^= 1;
    return c;
  };
  assert.throws(
    () => writeBlobFile(root, 'scripts/f', id, path.join(d, 'bad'), false, { tamper: flip }),
    (e) => e.message === "refused: main's own copy of the check changed while it ran: scripts/f",
  );
});

test("no copy of main's check is left behind, after a landing or after a refusal", () => {
  const leftIn = (own) => fs.readdirSync(own).filter((n) => n.startsWith('land-main-check-'));

  const ownOk = mkTmp('own-tmp-');
  const ok = checkRepo(withMain(MAIN_CHECK(':')), folderChange, FOLDER_TURN);
  succeeds(ok, ['piece', 'order-form', '-m', LAND_WORDS], { TMPDIR: ownOk });
  assert.deepEqual(leftIn(ownOk), [], 'after a landing');

  const ownNo = mkTmp('own-tmp-');
  const no = checkRepo(withMain('#!/bin/sh\nexit 1\n'), folderChange, FOLDER_TURN);
  refuses(no, ['piece', 'order-form', '-m', LAND_WORDS], { TMPDIR: ownNo }, /^land: refused: main's own check failed on /);
  assert.deepEqual(leftIn(ownNo), [], 'after a refusal');
});
